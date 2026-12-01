use std::{env, fs, io, path::Path};

fn package_files(root: &Path, directory: &Path, module: &mut String) -> io::Result<()> {
    let mut entries = fs::read_dir(directory)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_dir() {
            package_files(root, &path, module)?;
        } else if kind.is_file() {
            let relative = path.strip_prefix(root).unwrap();
            let virtual_path = relative.to_string_lossy().replace('\\', "/");
            if matches!(virtual_path.as_str(), "LICENSE" | "typst.toml")
                || virtual_path.ends_with(".typ")
            {
                module.push_str(&format!(
                    "({virtual_path:?}, include_bytes!({:?})),\n",
                    path.to_str().unwrap()
                ));
            }
        }
    }
    Ok(())
}

fn main() -> io::Result<()> {
    let manifest = env::var("CARGO_MANIFEST_DIR").unwrap();
    let root = Path::new(&manifest).join("../../typst-packages/bubblefish-manga");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut module = String::from("&[\n");
    package_files(&root, &root, &mut module)?;
    module.push_str("]\n");
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("package.rs"),
        module,
    )
}
