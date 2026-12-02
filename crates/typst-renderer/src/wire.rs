use crate::MAX_REQUEST_BYTES;
use serde::Deserialize;

pub enum Request {
    Render(RenderRequest),
    FontPreview,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
enum Operation {
    FontPreview,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRequest {
    pub snippet: String,
    pub vertical: bool,
    pub width: f64,
    pub height: f64,
    pub foreground: String,
    pub language: Option<String>,
    pub preamble: Option<String>,
    pub package: Option<PackageInput>,
    pub resource_key: String,
    pub resources: Option<Vec<ResourceInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInput {
    pub spec: String,
    pub entrypoint: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceInput {
    pub path: String,
    pub offset: usize,
    pub length: usize,
    pub kind: ResourceKind,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResourceKind {
    Font,
    Asset,
}

pub fn decode(bytes: &[u8]) -> Result<(Request, &[u8]), String> {
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err("Typst request exceeds 96 MiB".into());
    }
    let (length, remainder) = bytes
        .split_at_checked(4)
        .ok_or("Incomplete Typst request")?;
    let length = u32::from_le_bytes(length.try_into().unwrap()) as usize;
    let (header, attachments) = remainder
        .split_at_checked(length)
        .ok_or("Incomplete Typst request header")?;
    let request = match serde_json::from_slice::<RenderRequest>(header) {
        Ok(request) => {
            if !request.width.is_finite() || !request.height.is_finite() {
                return Err("Invalid Typst viewport".into());
            }
            Request::Render(request)
        }
        Err(error) => match serde_json::from_slice(header) {
            Ok(Operation::FontPreview) => Request::FontPreview,
            Err(_) => return Err(error.to_string()),
        },
    };
    Ok((request, attachments))
}
