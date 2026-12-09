//! Compile a translation in an isolated, in-memory Typst world.

mod font_preview;
mod wire;
mod world;

use serde::Serialize;
use typst::{
    diag::{Severity, SourceDiagnostic},
    layout::{Abs, Frame, FrameKind, Point, Size},
    syntax::package::PackageSpec,
};
use typst_layout::PagedDocument;
use wire::{RenderRequest, Request};
use world::{Resources, SnippetWorld, DEFAULT_PACKAGE};

pub const MAX_REQUEST_BYTES: usize = 96 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 12 * 1024 * 1024;
const POINTS_PER_CSS_PIXEL: f64 = 0.75;
const MAX_VIEWPORT: f64 = 320.0;
const MAX_SOURCE_BYTES: usize = 128 * 1024;

#[derive(Default)]
pub struct Renderer {
    resources: Option<(String, Resources)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Diagnostic {
    severity: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum Reply {
    Rendered {
        svg: String,
        width: f64,
        height: f64,
        truncated: bool,
        diagnostics: Vec<Diagnostic>,
    },
    FontPreview {
        families: Vec<font_preview::FamilyPreview>,
    },
    Error {
        message: String,
        diagnostics: Vec<Diagnostic>,
    },
    MissingResources,
}

impl Reply {
    fn error(message: impl Into<String>) -> Self {
        Self::Error {
            message: message.into(),
            diagnostics: vec![],
        }
    }
}

impl Renderer {
    pub fn render(&mut self, request: &[u8]) -> Vec<u8> {
        let response = self.render_request(request);
        let mut bytes = serde_json::to_vec(&response).expect("render response serializes");
        if bytes.len() > MAX_RESPONSE_BYTES {
            bytes = serde_json::to_vec(&Reply::error("Typst preview exceeds the output limit"))
                .expect("render error serializes");
        }
        bytes
    }

    fn render_request(&mut self, input: &[u8]) -> Reply {
        let (request, bytes) = match wire::decode(input) {
            Ok(decoded) => decoded,
            Err(message) => return Reply::error(message),
        };
        let Request::Render(request) = request else {
            return match font_preview::inspect(bytes) {
                Ok(families) => Reply::FontPreview { families },
                Err(message) => Reply::error(message),
            };
        };
        if request.resource_key.len() > 128 {
            return Reply::error("Invalid Typst resource revision");
        }
        if let Some(files) = &request.resources {
            let resources = match Resources::load(files, bytes) {
                Ok(resources) => resources,
                Err(message) => return Reply::error(message),
            };
            self.resources = Some((request.resource_key.clone(), resources));
        }
        let Some((key, resources)) = &self.resources else {
            return Reply::MissingResources;
        };
        if *key != request.resource_key {
            return Reply::MissingResources;
        }
        compile(request, resources)
    }
}

fn diagnostic(world: &SnippetWorld, diagnostic: &SourceDiagnostic) -> Diagnostic {
    Diagnostic {
        severity: match diagnostic.severity {
            Severity::Error => "error",
            Severity::Warning => "warning",
        },
        message: diagnostic.message.to_string(),
        line: world.snippet_line(diagnostic.span),
    }
}

fn compile(request: RenderRequest, resources: &Resources) -> Reply {
    let width = request.width.clamp(1.0, MAX_VIEWPORT) * POINTS_PER_CSS_PIXEL;
    let height = request.height.clamp(1.0, MAX_VIEWPORT) * POINTS_PER_CSS_PIXEL;
    let preamble = request.preamble.as_deref().unwrap_or_default();
    if request.snippet.len() > MAX_SOURCE_BYTES || preamble.len() > MAX_SOURCE_BYTES {
        return Reply::error("Typst source exceeds 128 KiB");
    }
    let (package, entrypoint) = match request.package {
        Some(package) => {
            let spec = match package.spec.parse::<PackageSpec>() {
                Ok(spec) => spec,
                Err(message) => return Reply::error(message.as_str()),
            };
            (spec, Some(package.entrypoint))
        }
        None => (
            DEFAULT_PACKAGE.parse().expect("built-in package spec"),
            None,
        ),
    };
    let color = request.foreground.as_str();
    if !matches!(color.len(), 4 | 7)
        || !color.starts_with('#')
        || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
    {
        return Reply::error("Invalid Typst foreground color");
    }
    let lang = request
        .language
        .as_deref()
        .and_then(|language| language.split(['-', '_']).next())
        .filter(|language| {
            matches!(language.len(), 2 | 3)
                && language.bytes().all(|byte| byte.is_ascii_lowercase())
        })
        .unwrap_or("zh");
    let fonts = match request.language.as_deref() {
        Some(language) if language.starts_with("ja") => {
            "\"Noto Sans CJK JP\", \"Noto Sans JP\", \"Hiragino Sans\", \"Yu Gothic\", "
        }
        Some(language) if language.starts_with("ko") => {
            "\"Noto Sans CJK KR\", \"Noto Sans KR\", \"Apple SD Gothic Neo\", \"Malgun Gothic\", "
        }
        Some("zh-TW" | "zh-HK" | "zh-Hant") => {
            "\"Noto Sans CJK TC\", \"Noto Sans TC\", \"PingFang TC\", \"Microsoft JhengHei\", "
        }
        _ => "\"Noto Sans CJK SC\", \"Noto Sans SC\", \"PingFang SC\", \"Microsoft YaHei\", ",
    };
    let language = request.language.as_deref().unwrap_or("zh");
    let font_list = resources.font_list(fonts, language);
    let header = format!(
        "#import \"{package}\": layout as bf-layout, ruby, emphasis-dot, tcy, vert, turn\n\
         #set page(width: auto, height: auto, margin: 0pt, fill: none)\n\
         #set text(font: ({font_list}), size: 10.5pt, fill: rgb(\"{color}\"), lang: \"{lang}\")\n\
         {preamble}\n\
         #show: body => bf-layout(body, vertical: {}, width: {width}pt, height: {height}pt)\n",
        request.vertical,
    );
    let world = match SnippetWorld::new(
        resources,
        &package,
        entrypoint.as_deref(),
        header,
        &request.snippet,
        language,
    ) {
        Ok(world) => world,
        Err(message) => return Reply::error(message),
    };
    let result = typst::compile::<PagedDocument>(&world);
    comemo::evict(16);
    let diagnostics: Vec<_> = result
        .warnings
        .iter()
        .take(16)
        .map(|warning| diagnostic(&world, warning))
        .collect();
    let document = match result.output {
        Ok(document) => document,
        Err(errors) => {
            let errors: Vec<_> = errors
                .iter()
                .take(16)
                .map(|error| diagnostic(&world, error))
                .collect();
            return Reply::Error {
                message: errors
                    .first()
                    .map(|error| error.message.clone())
                    .unwrap_or_else(|| "Typst compilation failed".into()),
                diagnostics: errors,
            };
        }
    };
    let Some(first_page) = document.pages().first() else {
        return Reply::error("Typst preview produced no page");
    };
    let mut page = first_page.clone();
    let size = page.frame.size();
    let viewport = Size::new(
        size.x.clamp(Abs::pt(POINTS_PER_CSS_PIXEL), Abs::pt(width)),
        size.y.clamp(Abs::pt(POINTS_PER_CSS_PIXEL), Abs::pt(height)),
    );
    let clipped_horizontally = size.x > viewport.x;
    let truncated = clipped_horizontally || size.y > viewport.y || document.pages().len() > 1;
    if size != viewport {
        let mut crop = Frame::new(viewport, FrameKind::Hard);
        let x = if request.vertical && clipped_horizontally {
            viewport.x - size.x
        } else {
            Abs::zero()
        };
        crop.push_frame(Point::new(x, Abs::zero()), page.frame);
        page.frame = crop;
    }
    let svg = typst_svg::svg(&page, &typst_svg::SvgOptions::default());
    Reply::Rendered {
        svg,
        width: viewport.x.to_pt() / POINTS_PER_CSS_PIXEL,
        height: viewport.y.to_pt() / POINTS_PER_CSS_PIXEL,
        truncated,
        diagnostics,
    }
}

#[cfg(test)]
mod tests {
    use super::Renderer;
    use serde_json::{json, Value};

    fn request(fields: Value, attachments: &[u8]) -> Vec<u8> {
        let header = serde_json::to_vec(&fields).unwrap();
        let mut bytes = (header.len() as u32).to_le_bytes().to_vec();
        bytes.extend(header);
        bytes.extend(attachments);
        bytes
    }

    fn sample(snippet: &str, vertical: bool, resources: Value) -> Value {
        json!({
            "snippet": snippet,
            "vertical": vertical,
            "width": 200,
            "height": 200,
            "foreground": "#111111",
            "resourceKey": "test",
            "resources": resources
        })
    }

    fn render(renderer: &mut Renderer, fields: Value, bytes: &[u8]) -> Value {
        serde_json::from_slice(&renderer.render(&request(fields, bytes))).unwrap()
    }

    const FONT_JP: &[u8] = include_bytes!("../../../public/typst-fonts/NotoSansJP-VF.ttf");
    const FONT_TC: &[u8] = include_bytes!("../../../public/typst-fonts/NotoSansTC-VF.ttf");

    #[test]
    fn previews_the_imported_font_without_replacing_render_resources() {
        let mut renderer = Renderer::default();
        let snippet = "#read(\"letters.txt\")";
        let ready = render(
            &mut renderer,
            sample(
                snippet,
                false,
                json!([{ "path": "letters.txt", "offset": 0, "length": 3, "kind": "asset" }]),
            ),
            b"abc",
        );
        assert_eq!(ready["status"], "rendered", "{ready}");

        let preview = render(
            &mut renderer,
            json!({ "operation": "fontPreview" }),
            FONT_JP,
        );
        assert_eq!(preview["status"], "fontPreview", "{preview}");
        let families = preview["families"].as_array().unwrap();
        assert_eq!(families.len(), 1);
        assert_eq!(families[0]["family"], "Noto Sans JP");
        assert!(families[0]["svg"].as_str().unwrap().contains("<path"));
        assert!(families[0]["width"].as_f64().unwrap() > 0.0);
        assert!(families[0]["height"].as_f64().unwrap() > 16.0);
        let cached = render(&mut renderer, sample(snippet, false, Value::Null), &[]);
        assert_eq!(cached, ready);
    }

    #[test]
    fn font_preview_reports_invalid_files_and_bounded_collection_headers() {
        let mut renderer = Renderer::default();
        let header = json!({ "operation": "fontPreview" });
        let invalid = render(&mut renderer, header.clone(), b"not a font");
        assert_eq!(invalid["status"], "error");
        assert_eq!(invalid["message"], "Invalid Typst font");

        let oversized = render(&mut renderer, header, b"ttcf\0\x01\0\0\xff\xff\xff\xff");
        assert_eq!(oversized["status"], "error");
        assert_eq!(
            oversized["message"],
            "Typst font collection has too many faces"
        );
    }

    #[test]
    fn finds_each_family_in_one_font_collection() {
        let mut collection = b"ttcf\0\x01\0\0\0\0\0\x03\0\0\0\0\0\0\0\0\0\0\0\0".to_vec();
        for (index, font) in [FONT_JP, FONT_TC, FONT_JP].into_iter().enumerate() {
            let face_offset = collection.len().next_multiple_of(4);
            collection.resize(face_offset, 0);
            let entry = 12 + index * 4;
            collection[entry..entry + 4].copy_from_slice(&(face_offset as u32).to_be_bytes());
            collection.extend_from_slice(font);
            // Table offsets in a collection are relative to the file start, not the face.
            let table_count = u16::from_be_bytes(font[4..6].try_into().unwrap()) as usize;
            for table in 0..table_count {
                let entry = 12 + table * 16 + 8;
                let offset = u32::from_be_bytes(font[entry..entry + 4].try_into().unwrap());
                let offset = offset + face_offset as u32;
                collection[face_offset + entry..face_offset + entry + 4]
                    .copy_from_slice(&offset.to_be_bytes());
            }
        }
        let preview = render(
            &mut Renderer::default(),
            json!({ "operation": "fontPreview" }),
            &collection,
        );
        assert_eq!(preview["status"], "fontPreview", "{preview}");
        let families = preview["families"].as_array().unwrap();
        assert_eq!(families.len(), 2);
        assert_eq!(families[0]["family"], "Noto Sans JP");
        assert_eq!(families[1]["family"], "Noto Sans TC");
        for family in families {
            assert!(family["svg"].as_str().unwrap().contains("<path"));
            assert!(family["height"].as_f64().unwrap() > 16.0);
        }
        assert_ne!(families[0]["svg"], families[1]["svg"]);
    }

    #[test]
    fn compiles_horizontal_and_vertical_manga() {
        let mut renderer = Renderer::default();
        let snippet = "你好ABC？！～～#strong[漫画]#strike[线]#emphasis-dot[点]#ruby([字], [zi])";
        let horizontal = render(&mut renderer, sample(snippet, false, json!([])), &[]);
        let vertical = render(&mut renderer, sample(snippet, true, Value::Null), &[]);
        for result in [&horizontal, &vertical] {
            assert_eq!(result["status"], "rendered", "{result}");
            assert!(result["svg"].as_str().unwrap().contains("<path"));
        }
        assert!(vertical["height"].as_f64().unwrap() > vertical["width"].as_f64().unwrap());
        assert!(horizontal["width"].as_f64().unwrap() > horizontal["height"].as_f64().unwrap());
    }

    #[test]
    fn bounds_output_and_reports_source_lines() {
        let mut renderer = Renderer::default();
        let mut long = sample(&"漫画".repeat(100), true, json!([]));
        long["width"] = json!(48);
        let cropped = render(&mut renderer, long, &[]);
        assert_eq!(cropped["status"], "rendered", "{cropped}");
        assert_eq!(cropped["width"], 48.0);
        assert_eq!(cropped["truncated"], true);

        let error = render(
            &mut renderer,
            sample("第一行\n#unknown-render-command()", false, Value::Null),
            &[],
        );
        assert_eq!(error["status"], "error");
        assert_eq!(error["diagnostics"][0]["line"], 2);
    }

    #[test]
    fn loads_explicit_files_and_rejects_unregistered_access() {
        let mut renderer = Renderer::default();
        let snippet = "#read(\"letters.txt\")";
        let missing = render(&mut renderer, sample(snippet, false, Value::Null), &[]);
        assert_eq!(missing["status"], "missingResources");
        let ready = render(
            &mut renderer,
            sample(
                snippet,
                false,
                json!([{ "path": "letters.txt", "offset": 0, "length": 3, "kind": "asset" }]),
            ),
            b"abc",
        );
        assert_eq!(ready["status"], "rendered", "{ready}");
        let forbidden = render(
            &mut renderer,
            sample("#read(\"/Cargo.toml\")", false, Value::Null),
            &[],
        );
        assert_eq!(forbidden["status"], "error");
        assert!(forbidden["message"]
            .as_str()
            .unwrap()
            .contains("file not found"));
    }

    #[test]
    fn loads_a_replacement_package_and_preamble() {
        let module = br#"
#let layout(body, vertical: true, width: 10pt, height: 10pt) = box(body)
#let ruby(body, rt) = body
#let emphasis-dot(body) = body
#let tcy(body) = body
#let vert(body) = body
#let turn(body) = body
"#;
        let mut fields = sample(
            "#greeting",
            false,
            json!([{
                "path": "packages/local/sample/0.1.0/render.typ",
                "offset": 0,
                "length": module.len(),
                "kind": "asset"
            }]),
        );
        fields["package"] = json!({ "spec": "@local/sample:0.1.0", "entrypoint": "render.typ" });
        fields["preamble"] = json!("#let greeting = [hello]\n#set text(fill: rgb(\"#ef0000\"))");
        let output = render(&mut Renderer::default(), fields, module);
        assert_eq!(output["status"], "rendered", "{output}");
        assert!(output["svg"].as_str().unwrap().contains("#ef0000"));
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::Renderer;
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    #[derive(Default)]
    pub struct TypstRenderer(Renderer);

    #[wasm_bindgen]
    impl TypstRenderer {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            Self::default()
        }

        pub fn render(&mut self, request: &[u8]) -> Vec<u8> {
            self.0.render(request)
        }
    }
}
