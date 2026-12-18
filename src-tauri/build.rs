fn main() {
    if std::env::var_os("CARGO_FEATURE_DESKTOP").is_some() {
        println!(
            "cargo:rustc-env=SUPER_OFFER_TARGET={}",
            std::env::var("TARGET").unwrap()
        );
        tauri_build::build();
    }
}
