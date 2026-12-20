use super::{authorized, err, image_path, lock, project_path, HostState};
use bubblefish_wasm::{probe_image, ImageProbe};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::Manager;

const MAX_IMAGE_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Deserialize)]
pub struct ProjectImagePage {
    id: String,
    filename: String,
    checksum: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectImageMatchMode {
    Exact,
    Hash,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectImageMatch {
    path: String,
    name: String,
    probe: ImageProbe,
    page_ids: Vec<String>,
}

#[tauri::command]
pub async fn platform_match_project_images(
    app: tauri::AppHandle,
    project_path: String,
    pages: Vec<ProjectImagePage>,
    mode: ProjectImageMatchMode,
) -> Result<Vec<ProjectImageMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<HostState>();
        match_project_images(&state, Path::new(&project_path), pages, mode)
    })
    .await
    .map_err(err)?
}

fn match_project_images(
    state: &HostState,
    path: &Path,
    pages: Vec<ProjectImagePage>,
    mode: ProjectImageMatchMode,
) -> Result<Vec<ProjectImageMatch>, String> {
    let project = authorized(state, path)?;
    if !project_path(&project) {
        return Err("Expected project path".into());
    }
    let directory = project.parent().ok_or("Project has no parent directory")?;
    let mut matches = match mode {
        ProjectImageMatchMode::Exact => find_exact_matches(directory, pages),
        ProjectImageMatchMode::Hash => find_hash_matches(directory, pages)?,
    };
    matches.sort_unstable_by(|left, right| left.path.cmp(&right.path));
    let mut granted_paths = lock(&state.authorized)?;
    granted_paths.extend(
        matches
            .iter()
            .map(|candidate| PathBuf::from(&candidate.path)),
    );
    Ok(matches)
}

fn checksum_text(value: &str) -> &str {
    match value.get(..4) {
        Some(prefix) if prefix.eq_ignore_ascii_case("md5:") => &value[4..],
        _ => value,
    }
}

fn valid_basename(name: &str) -> bool {
    let path = Path::new(name);
    !name.contains(['/', '\\', '\0'])
        && (!cfg!(windows) || !name.contains(':'))
        && path.file_name() == Some(path.as_os_str())
        && image_path(path)
}

fn probe_candidate(directory: &Path, path: &Path) -> Option<(String, String, ImageProbe)> {
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    if canonical.parent() != Some(directory) || canonical.file_name() != path.file_name() {
        return None;
    }
    let name = canonical.file_name()?.to_str()?.to_owned();
    let path_text = canonical.to_str()?.to_owned();
    let mut bytes = Vec::new();
    fs::File::open(canonical)
        .ok()?
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let probe = probe_image(&bytes).ok()?;
    Some((path_text, name, probe))
}

fn find_exact_matches(directory: &Path, pages: Vec<ProjectImagePage>) -> Vec<ProjectImageMatch> {
    let mut by_filename = HashMap::<String, Vec<ProjectImagePage>>::new();
    for page in pages {
        if valid_basename(&page.filename) {
            by_filename
                .entry(page.filename.clone())
                .or_default()
                .push(page);
        }
    }
    by_filename
        .into_iter()
        .filter_map(|(filename, pages)| {
            let (path, name, probe) = probe_candidate(directory, &directory.join(filename))?;
            let page_ids: Vec<_> = pages
                .into_iter()
                .filter(|page| match page.checksum.as_deref() {
                    None | Some("") => true,
                    Some(checksum) => checksum_text(checksum).eq_ignore_ascii_case(&probe.checksum),
                })
                .map(|page| page.id)
                .collect();
            (!page_ids.is_empty()).then_some(ProjectImageMatch {
                path,
                name,
                probe,
                page_ids,
            })
        })
        .collect()
}

fn find_hash_matches(
    directory: &Path,
    pages: Vec<ProjectImagePage>,
) -> Result<Vec<ProjectImageMatch>, String> {
    let mut by_checksum = HashMap::<String, Vec<String>>::new();
    for page in pages {
        if let Some(checksum) = page.checksum.as_deref().map(checksum_text) {
            if checksum.len() == 32 && checksum.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                by_checksum
                    .entry(checksum.to_ascii_lowercase())
                    .or_default()
                    .push(page.id);
            }
        }
    }
    if by_checksum.is_empty() {
        return Ok(Vec::new());
    }
    let matches = fs::read_dir(directory)
        .map_err(err)?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let candidate = entry.path();
            if !image_path(&candidate) {
                return None;
            }
            let (path, name, probe) = probe_candidate(directory, &candidate)?;
            let page_ids = by_checksum.get(&probe.checksum)?.clone();
            Some(ProjectImageMatch {
                path,
                name,
                probe,
                page_ids,
            })
        })
        .collect();
    Ok(matches)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authorize;
    use std::sync::atomic::{AtomicU32, Ordering};

    const PAGE_1: &[u8] = include_bytes!("../../tests/fixtures/images/page-1.png");
    const PAGE_2: &[u8] = include_bytes!("../../tests/fixtures/images/page-2.png");
    const PAGE_3: &[u8] = include_bytes!("../../tests/fixtures/images/page-3.png");

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            static COUNTER: AtomicU32 = AtomicU32::new(0);
            let directory = std::env::temp_dir().canonicalize().unwrap().join(format!(
                "bf-project-images-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&directory).unwrap();
            Self(directory)
        }

        fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        }

        fn project(&self) -> PathBuf {
            self.file(
                "chapter.lp",
                include_bytes!("../../crates/formats/tests/fixtures/legacy.lp"),
            )
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn page(id: &str, filename: &str, checksum: Option<&str>) -> ProjectImagePage {
        ProjectImagePage {
            id: id.into(),
            filename: filename.into(),
            checksum: checksum.map(str::to_owned),
        }
    }

    #[test]
    fn exact_requires_name_and_checksum_when_available() {
        let state = HostState::default();
        let directory = TestDirectory::new();
        let project = directory.project();
        let exact = directory.file("Page-1.png", PAGE_1);
        let same_bytes = directory.file("renamed.png", PAGE_1);
        let wrong = directory.file("wrong.png", PAGE_2);
        let labelplus = directory.file("labelplus.png", PAGE_3);
        let nested = directory.file("subdirectory/nested.png", PAGE_3);
        directory.file("broken.png", b"not an image");
        let checksum = probe_image(PAGE_1).unwrap().checksum;
        let uppercase = format!("MD5:{}", checksum.to_ascii_uppercase());

        assert!(
            match_project_images(&state, &project, Vec::new(), ProjectImageMatchMode::Exact)
                .is_err()
        );
        authorize(&state, &project).unwrap();
        let pages = vec![
            page("prefixed", "Page-1.png", Some(&uppercase)),
            page("bare", "Page-1.png", Some(&checksum)),
            page("incorrect", "wrong.png", Some(&checksum)),
            page("missing", "missing.png", Some(&checksum)),
            page("different-case", "page-1.png", Some(&checksum)),
            page("checksumless", "labelplus.png", None),
            page("nested", "subdirectory/nested.png", None),
            page("absolute-path", wrong.to_str().unwrap(), None),
            page("invalid", "broken.png", None),
        ];
        let found =
            match_project_images(&state, &project, pages, ProjectImageMatchMode::Exact).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].name, "Page-1.png");
        assert_eq!(found[0].page_ids, ["prefixed", "bare"]);
        assert_eq!(found[0].probe.checksum, checksum);
        assert_eq!(found[1].name, "labelplus.png");
        assert_eq!(found[1].page_ids, ["checksumless"]);
        assert!(authorized(&state, &exact).is_ok());
        assert!(authorized(&state, &labelplus).is_ok());
        assert!(authorized(&state, &same_bytes).is_err());
        assert!(authorized(&state, &wrong).is_err());
        assert!(authorized(&state, &nested).is_err());
        assert!(
            match_project_images(&state, &exact, Vec::new(), ProjectImageMatchMode::Hash).is_err()
        );
    }

    #[test]
    fn hash_returns_all_matching_direct_siblings() {
        let state = HostState::default();
        let directory = TestDirectory::new();
        let project = directory.project();
        let renamed = directory.file("renamed.png", PAGE_1);
        let duplicate = directory.file("duplicate.png", PAGE_1);
        let unrelated = directory.file("unrelated.png", PAGE_2);
        let nested = directory.file("subdirectory/nested.png", PAGE_3);
        directory.file("broken.png", b"not an image");

        authorize(&state, &project).unwrap();
        let checksum = probe_image(PAGE_1).unwrap().checksum;
        let nested_checksum = probe_image(PAGE_3).unwrap().checksum;
        let pages = vec![
            page("first", "original.png", Some(&checksum)),
            page("second", "second.png", Some(&checksum)),
            page("checksumless", "unrelated.png", None),
            page("nested", "nested.png", Some(&nested_checksum)),
        ];
        let found =
            match_project_images(&state, &project, pages, ProjectImageMatchMode::Hash).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].name, "duplicate.png");
        assert_eq!(found[1].name, "renamed.png");
        for candidate in found {
            assert_eq!(candidate.probe.checksum, checksum);
            assert_eq!(candidate.page_ids, ["first", "second"]);
        }
        assert!(authorized(&state, &renamed).is_ok());
        assert!(authorized(&state, &duplicate).is_ok());
        assert!(authorized(&state, &unrelated).is_err());
        assert!(authorized(&state, &nested).is_err());
    }
}
