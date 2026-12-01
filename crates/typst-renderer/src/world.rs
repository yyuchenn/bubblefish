use crate::wire::{ResourceInput, ResourceKind};
use std::{collections::HashMap, path::PathBuf, sync::OnceLock};
use typst::{
    diag::{FileError, FileResult},
    foundations::{Bytes, Datetime, Duration},
    syntax::{
        package::PackageSpec, DiagSpan, DiagSpanKind, FileId, RootedPath, Source, VirtualPath,
        VirtualRoot,
    },
    text::{Font, FontBook},
    utils::LazyHash,
    Library, LibraryExt, World,
};

pub const DEFAULT_PACKAGE: &str = "@local/bubblefish-manga:0.1.0";
const MAIN_PATH: &str = "__bubblefish_preview.typ";
const BUNDLED_FILES: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/package.rs"));
const MAX_RESOURCES: usize = 256;

static LIBRARY: OnceLock<LazyHash<Library>> = OnceLock::new();
static STOCK_FONTS: OnceLock<Vec<Font>> = OnceLock::new();

struct VirtualFile {
    bytes: Bytes,
    source: OnceLock<FileResult<Source>>,
}

impl VirtualFile {
    fn new(bytes: Bytes) -> Self {
        Self {
            bytes,
            source: OnceLock::new(),
        }
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        self.source
            .get_or_init(|| {
                let text = std::str::from_utf8(&self.bytes).map_err(|_| FileError::InvalidUtf8)?;
                Ok(Source::new(id, text.into()))
            })
            .clone()
    }
}

pub struct Resources {
    files: HashMap<String, VirtualFile>,
    fonts: Vec<Font>,
}

fn valid_path(path: &str) -> bool {
    path.len() <= 512
        && !path.contains(['\\', ':', '\0'])
        && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
        && path != MAIN_PATH
}

impl Resources {
    pub fn load(inputs: &[ResourceInput], attachments: &[u8]) -> Result<Self, String> {
        if inputs.len() > MAX_RESOURCES {
            return Err("Too many Typst resources".into());
        }
        let mut files = HashMap::new();
        let mut fonts = vec![];
        for input in inputs {
            if !valid_path(&input.path) || files.contains_key(&input.path) {
                return Err(format!(
                    "Invalid or duplicate Typst resource: {}",
                    input.path
                ));
            }
            let bytes = input
                .offset
                .checked_add(input.length)
                .and_then(|end| attachments.get(input.offset..end))
                .ok_or("Incomplete Typst resource")?;
            let bytes = Bytes::new(bytes.to_vec());
            if matches!(input.kind, ResourceKind::Font) {
                let start = fonts.len();
                fonts.extend(Font::iter(bytes.clone()));
                if start == fonts.len() {
                    return Err(format!("Invalid Typst font: {}", input.path));
                }
            }
            files.insert(input.path.clone(), VirtualFile::new(bytes));
        }
        Ok(Self { files, fonts })
    }

    pub fn font_list(&self, requested: &str, language: &str) -> String {
        let family = requested
            .split(',')
            .map(|name| name.trim().trim_matches('"'))
            .find(|name| {
                self.fonts
                    .iter()
                    .chain(native_fonts(language))
                    .any(|font| font.info().family.eq_ignore_ascii_case(name))
            });
        family.map_or_else(
            || "\"Libertinus Serif\", ".into(),
            |name| format!("\"{name}\", \"Libertinus Serif\", "),
        )
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn native_fonts(language: &str) -> &'static [Font] {
    const SC: &[u8] = include_bytes!("../../../public/typst-fonts/NotoSansSC-VF.ttf");
    const TC: &[u8] = include_bytes!("../../../public/typst-fonts/NotoSansTC-VF.ttf");
    const JP: &[u8] = include_bytes!("../../../public/typst-fonts/NotoSansJP-VF.ttf");
    static SC_FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    static TC_FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    static JP_FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    let (data, fonts) = if language.starts_with("ja") {
        (JP, &JP_FONTS)
    } else if matches!(language, "zh-TW" | "zh-HK" | "zh-Hant") {
        (TC, &TC_FONTS)
    } else {
        (SC, &SC_FONTS)
    };
    fonts.get_or_init(|| Font::iter(Bytes::new(data)).collect())
}

#[cfg(target_arch = "wasm32")]
fn native_fonts(_: &str) -> &'static [Font] {
    &[]
}

pub struct SnippetWorld<'a> {
    main: Source,
    snippet_start: usize,
    resources: &'a Resources,
    fonts: Vec<Font>,
    book: LazyHash<FontBook>,
    selected_package: PackageSpec,
    selected_manifest: Option<VirtualFile>,
    bundled: &'static HashMap<String, VirtualFile>,
}

fn package_path(spec: &PackageSpec, path: &str) -> String {
    format!(
        "packages/{}/{}/{}/{path}",
        spec.namespace, spec.name, spec.version
    )
}

impl<'a> SnippetWorld<'a> {
    pub fn new(
        resources: &'a Resources,
        package: &PackageSpec,
        entrypoint: Option<&str>,
        mut header: String,
        snippet: &str,
        language: &str,
    ) -> Result<Self, String> {
        let snippet_start = header.len();
        header.push_str(snippet);
        let main_id = FileId::new(RootedPath::new(
            VirtualRoot::Project,
            VirtualPath::new(MAIN_PATH).expect("valid virtual path"),
        ));
        let main = Source::new(main_id, header);
        let selected_manifest = if let Some(entrypoint) = entrypoint {
            if !valid_path(entrypoint)
                || !entrypoint.ends_with(".typ")
                || !resources
                    .files
                    .contains_key(&package_path(package, entrypoint))
            {
                return Err(format!(
                    "Typst package entrypoint unavailable: {package}/{entrypoint}"
                ));
            }
            let name = serde_json::to_string(package.name.as_str()).unwrap();
            let entrypoint = serde_json::to_string(entrypoint).unwrap();
            let manifest = format!(
                "[package]\nname = {name}\nversion = \"{}\"\nentrypoint = {entrypoint}\n",
                package.version,
            );
            Some(VirtualFile::new(Bytes::new(manifest)))
        } else {
            None
        };
        let stock = STOCK_FONTS.get_or_init(|| {
            typst_assets::fonts()
                .flat_map(|bytes| Font::iter(Bytes::new(bytes)))
                .collect()
        });
        let fonts: Vec<_> = resources
            .fonts
            .iter()
            .chain(native_fonts(language))
            .chain(stock)
            .cloned()
            .collect();
        let book = LazyHash::new(FontBook::from_infos(
            fonts.iter().map(|font| font.info().clone()),
        ));
        static BUNDLED: OnceLock<HashMap<String, VirtualFile>> = OnceLock::new();
        let bundled = BUNDLED.get_or_init(|| {
            BUNDLED_FILES
                .iter()
                .map(|(path, bytes)| (path.to_string(), VirtualFile::new(Bytes::new(*bytes))))
                .collect()
        });
        Ok(Self {
            main,
            snippet_start,
            selected_package: package.clone(),
            selected_manifest,
            resources,
            fonts,
            book,
            bundled,
        })
    }

    pub fn snippet_line(&self, span: DiagSpan) -> Option<usize> {
        let start = match span.get() {
            DiagSpanKind::Number { id, num, sub_range } if id == self.main.id() => {
                self.main.range(num, sub_range)?.start
            }
            _ => return None,
        };
        let prefix = self.main.text().get(self.snippet_start..start)?;
        Some(prefix.bytes().filter(|&byte| byte == b'\n').count() + 1)
    }

    fn lookup(&self, id: FileId) -> FileResult<&VirtualFile> {
        let path = id.vpath().get_without_slash();
        let file = match id.root() {
            VirtualRoot::Project => self.resources.files.get(path),
            VirtualRoot::Package(spec) if spec.to_string() == DEFAULT_PACKAGE => {
                self.bundled.get(path)
            }
            VirtualRoot::Package(spec) => {
                let manifest = (spec == &self.selected_package && path == "typst.toml")
                    .then(|| self.selected_manifest.as_ref())
                    .flatten();
                manifest.or_else(|| self.resources.files.get(&package_path(spec, path)))
            }
        };
        file.ok_or_else(|| FileError::NotFound(PathBuf::from(path)))
    }
}

impl World for SnippetWorld<'_> {
    fn library(&self) -> &LazyHash<Library> {
        LIBRARY.get_or_init(|| LazyHash::new(Library::default()))
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() {
            Ok(self.main.clone())
        } else {
            self.lookup(id)?.source(id)
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main.id() {
            Ok(Bytes::new(self.main.text().to_owned()))
        } else {
            Ok(self.lookup(id)?.bytes.clone())
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }

    fn today(&self, _: Option<Duration>) -> Option<Datetime> {
        None
    }
}
