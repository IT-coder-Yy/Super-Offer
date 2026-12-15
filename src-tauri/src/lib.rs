pub mod audio;
pub mod backup;
pub mod browser;
#[cfg(feature = "desktop")]
pub mod desktop;
pub mod domain;
pub mod files;
pub mod interview;
pub mod knowledge;
pub mod materials;
pub mod model;
pub mod retrieval;
pub mod s4;
pub mod safe_fs;
pub mod source;
pub mod store;
#[cfg(feature = "desktop")]
mod updates;
pub mod vault;

#[cfg(test)]
mod backup_tests;
#[cfg(test)]
mod tests;
