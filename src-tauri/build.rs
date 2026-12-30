use std::{env, fs, io, path::Path};

fn add_assets(root: &Path, dir: &Path, table: &mut String) -> io::Result<()> {
    let mut entries = fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_dir() {
            add_assets(root, &path, table)?;
        } else if kind.is_file() {
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            table.push_str(&format!("{name:?} => Some(include_bytes!({path:?})),\n"));
        }
    }
    Ok(())
}

fn main() {
    // The distributed web dashboard serves the same static build as the desktop.
    let dist = Path::new("../dist");
    println!("cargo:rerun-if-changed={}", dist.display());
    let mut table = String::from(
        "fn embedded_asset(name: &str) -> Option<&'static [u8]> {\nmatch name {\n",
    );
    if dist.is_dir() {
        let root = dist.canonicalize().expect("resolve frontend assets");
        add_assets(&root, &root, &mut table).expect("collect frontend assets");
    }
    table.push_str("_ => None,\n}}\n");
    let out = env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR");
    fs::write(Path::new(&out).join("web_assets.rs"), table).expect("write web asset table");
    tauri_build::build()
}
