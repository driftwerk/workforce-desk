//! What a file is called where the person is shown it.

use std::ffi::OsStr;
use std::path::Path;

/// The longest name a file can have, in bytes.
const LONGEST_NAME: usize = 255;
/// What would be drawn as a page, which may ask for things elsewhere: Apple
/// doesn't say that its viewer won't let it.
const PAGES: [&str; 11] = [
    "html",
    "htm",
    "shtml",
    "xhtml",
    "xht",
    "svg",
    "svgz",
    "webarchive",
    "mht",
    "mhtml",
    "xml",
];

/// What of `name` can be a file's, with its ending. A page is shown as the
/// words it is written in.
pub fn shown_as(name: &str) -> String {
    let name = Path::new(name).file_name().and_then(OsStr::to_str);
    let name = name.unwrap_or("File");
    let ending = Path::new(name).extension().and_then(OsStr::to_str);
    let ending = ending.map(str::to_lowercase).unwrap_or_default();
    let (stem, ending) = match name.rfind('.') {
        _ if PAGES.contains(&ending.as_str()) => (name, ".txt"),
        Some(at) if name.len() - at <= 32 => name.split_at(at),
        _ => (name, ""),
    };
    let most = stem.len().min(LONGEST_NAME - ending.len());
    let at = (0..=most).rev().find(|at| stem.is_char_boundary(*at));
    format!("{}{ending}", &stem[..at.unwrap_or_default()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_shown_by_a_name_it_can_have_and_a_page_as_words() {
        for (name, shown) in [
            ("Plan.pdf", "Plan.pdf"),
            ("../../Plan.v2.pdf", "Plan.v2.pdf"),
            ("..", "File"),
            ("", "File"),
            (".notes", ".notes"),
            ("Report.HTML", "Report.HTML.txt"),
            ("logo.svg", "logo.svg.txt"),
            ("page.mht", "page.mht.txt"),
            ("feed.xml", "feed.xml.txt"),
        ] {
            assert_eq!(shown_as(name), shown, "{name}");
        }
        for ending in [".pdf", ".html", ""] {
            let shown = shown_as(&format!("{}{ending}", "\u{e9}".repeat(200)));
            assert!((253..=255).contains(&shown.len()), "{ending}");
        }
        assert!(shown_as(&format!("{}.pdf", "a".repeat(300))).ends_with("a.pdf"));
    }
}
