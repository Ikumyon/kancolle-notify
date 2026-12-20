use std::env;
use std::fs;
use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=../protocol/assets/app.ico");
    println!("cargo:rerun-if-changed=assets/bundle");
    println!("cargo:rerun-if-env-changed=KANCOLLE_RELEASE_VERSION");
    println!("cargo:rerun-if-env-changed=KANCOLLE_SERVER_HASH");

    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("../protocol/assets/app.ico");
        res.compile().expect("failed to compile Windows icon resource");
    }

    let out_dir = env::var("OUT_DIR").unwrap();
    let out_path = Path::new(&out_dir);
    let bundle_dir = Path::new("assets/bundle");

    for name in ["server-worker.js", "extension.zip", "desktop.zip"] {
        let src = bundle_dir.join(name);
        let dst = out_path.join(name);
        if src.exists() {
            fs::copy(&src, &dst).expect("failed to copy embedded bundle asset");
        } else {
            fs::write(&dst, b"").expect("failed to write empty placeholder asset");
        }
    }
}
