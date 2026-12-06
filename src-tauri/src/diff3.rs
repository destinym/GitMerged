use serde::{Deserialize, Serialize};
use similar::{ChangeTag, DiffOp, TextDiff};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HunkKind {
    OursOnly,
    TheirsOnly,
    BothSame,
    Conflict,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeHunk {
    pub id: usize,
    pub kind: HunkKind,
    pub base_start: usize,
    pub base_end: usize,
    pub ours_start: usize,
    pub ours_end: usize,
    pub theirs_start: usize,
    pub theirs_end: usize,
    pub base_text: String,
    pub ours_text: String,
    pub theirs_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreeWayMergeData {
    pub file_path: String,
    pub base: String,
    pub ours: String,
    pub theirs: String,
    pub hunks: Vec<MergeHunk>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRange {
    pub start_line: usize,
    pub end_line: usize,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineSpan {
    pub line: usize,
    pub from_col: usize,
    pub to_col: usize,
    pub kind: String, // "added" | "deleted"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffChange {
    pub left_start: usize,
    pub left_end: usize,
    pub right_start: usize,
    pub right_end: usize,
    pub kind: String, // "added" | "deleted" | "modified"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeDiffLine {
    pub kind: String, // "context" | "added" | "deleted"
    pub left_line: Option<usize>,
    pub right_line: Option<usize>,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeDiffHunk {
    pub header: String,
    pub left_start: usize,
    pub right_start: usize,
    pub lines: Vec<LargeDiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TwoWayDiffData {
    pub file_path: String,
    pub left_label: String,
    pub right_label: String,
    pub left_content: String,
    pub right_content: String,
    pub left_ranges: Vec<DiffRange>,
    pub right_ranges: Vec<DiffRange>,
    pub left_inline: Vec<InlineSpan>,
    pub right_inline: Vec<InlineSpan>,
    pub changes: Vec<DiffChange>,
    pub is_binary: bool,
    pub is_image: bool,
    pub left_image_data_url: Option<String>,
    pub right_image_data_url: Option<String>,
    pub is_large_file: bool,
    pub is_lock_file: bool,
    pub left_size: usize,
    pub right_size: usize,
    pub added_lines: usize,
    pub deleted_lines: usize,
    pub total_hunks: usize,
    pub hunks_truncated: bool,
    pub large_hunks: Vec<LargeDiffHunk>,
}

pub const MAX_LARGE_LINE_CHARS: usize = 1500;
pub const MAX_LARGE_HUNKS: usize = 250;
pub const MAX_LARGE_STORED_LINES: usize = 6000;

fn clip_large_line(raw: &str, max_chars: usize) -> (String, bool) {
    let trimmed = raw.strip_suffix('\r').unwrap_or(raw);
    let mut iter = trimmed.char_indices();
    if let Some((byte_idx, _)) = iter.nth(max_chars) {
        (trimmed[..byte_idx].to_string(), true)
    } else {
        (trimmed.to_string(), false)
    }
}

fn parse_hunk_header_starts(header: &str) -> (usize, usize) {
    // Parse "@@ -12,7 +15,9 @@ ..." -> (12, 15)
    let mut left_start = 1usize;
    let mut right_start = 1usize;
    if let Some(rest) = header.strip_prefix("@@ ") {
        let mut parts = rest.split_whitespace();
        if let Some(old_part) = parts.next() {
            if let Some(num) = old_part.strip_prefix('-') {
                let s = num.split(',').next().unwrap_or("1");
                if let Ok(v) = s.parse::<usize>() {
                    left_start = v;
                }
            }
        }
        if let Some(new_part) = parts.next() {
            if let Some(num) = new_part.strip_prefix('+') {
                let s = num.split(',').next().unwrap_or("1");
                if let Ok(v) = s.parse::<usize>() {
                    right_start = v;
                }
            }
        }
    }
    (left_start, right_start)
}

pub fn parse_unified_diff_to_large_diff(
    file_path: String,
    left_label: String,
    right_label: String,
    is_lock_file: bool,
    left_size: usize,
    right_size: usize,
    unified_text: &str,
) -> TwoWayDiffData {
    let mut hunks: Vec<LargeDiffHunk> = Vec::new();
    let mut cur_hunk: Option<LargeDiffHunk> = None;
    let mut left_no = 0usize;
    let mut right_no = 0usize;
    let mut added_lines = 0usize;
    let mut deleted_lines = 0usize;
    let mut total_hunks = 0usize;
    let mut stored_lines = 0usize;
    let mut hunks_truncated = false;
    let mut in_hunk = false;

    for raw_line in unified_text.lines() {
        if raw_line.starts_with("@@ ") {
            if let Some(h) = cur_hunk.take() {
                hunks.push(h);
            }
            total_hunks += 1;
            in_hunk = true;
            let (ls, rs) = parse_hunk_header_starts(raw_line);
            left_no = ls;
            right_no = rs;
            if hunks.len() < MAX_LARGE_HUNKS && stored_lines < MAX_LARGE_STORED_LINES {
                let (hdr, _) = clip_large_line(raw_line, 240);
                cur_hunk = Some(LargeDiffHunk {
                    header: hdr,
                    left_start: ls,
                    right_start: rs,
                    lines: Vec::new(),
                });
            } else {
                hunks_truncated = true;
            }
            continue;
        }
        if !in_hunk {
            continue;
        }
        if raw_line.starts_with("\\ No newline") {
            continue;
        }
        if let Some(rest) = raw_line.strip_prefix('+') {
            added_lines += 1;
            if let Some(ref mut h) = cur_hunk {
                if stored_lines < MAX_LARGE_STORED_LINES {
                    let (text, truncated) = clip_large_line(rest, MAX_LARGE_LINE_CHARS);
                    h.lines.push(LargeDiffLine {
                        kind: "added".to_string(),
                        left_line: None,
                        right_line: Some(right_no),
                        text,
                        truncated,
                    });
                    stored_lines += 1;
                } else {
                    hunks_truncated = true;
                }
            }
            right_no += 1;
        } else if let Some(rest) = raw_line.strip_prefix('-') {
            deleted_lines += 1;
            if let Some(ref mut h) = cur_hunk {
                if stored_lines < MAX_LARGE_STORED_LINES {
                    let (text, truncated) = clip_large_line(rest, MAX_LARGE_LINE_CHARS);
                    h.lines.push(LargeDiffLine {
                        kind: "deleted".to_string(),
                        left_line: Some(left_no),
                        right_line: None,
                        text,
                        truncated,
                    });
                    stored_lines += 1;
                } else {
                    hunks_truncated = true;
                }
            }
            left_no += 1;
        } else if let Some(rest) = raw_line.strip_prefix(' ') {
            if let Some(ref mut h) = cur_hunk {
                if stored_lines < MAX_LARGE_STORED_LINES {
                    let (text, truncated) = clip_large_line(rest, MAX_LARGE_LINE_CHARS);
                    h.lines.push(LargeDiffLine {
                        kind: "context".to_string(),
                        left_line: Some(left_no),
                        right_line: Some(right_no),
                        text,
                        truncated,
                    });
                    stored_lines += 1;
                } else {
                    hunks_truncated = true;
                }
            }
            left_no += 1;
            right_no += 1;
        }
    }

    if let Some(h) = cur_hunk.take() {
        hunks.push(h);
    }

    TwoWayDiffData {
        file_path,
        left_label,
        right_label,
        left_content: String::new(),
        right_content: String::new(),
        left_ranges: Vec::new(),
        right_ranges: Vec::new(),
        left_inline: Vec::new(),
        right_inline: Vec::new(),
        changes: Vec::new(),
        is_binary: false,
        is_image: false,
        left_image_data_url: None,
        right_image_data_url: None,
        is_large_file: true,
        is_lock_file,
        left_size,
        right_size,
        added_lines,
        deleted_lines,
        total_hunks,
        hunks_truncated,
        large_hunks: hunks,
    }
}

pub fn compute_large_diff_from_strings(
    file_path: String,
    left_label: String,
    right_label: String,
    is_lock_file: bool,
    left_size: usize,
    right_size: usize,
    left_content: &str,
    right_content: &str,
) -> TwoWayDiffData {
    let diff = TextDiff::configure()
        .algorithm(similar::Algorithm::Patience)
        .diff_lines(left_content, right_content);
    let unified = diff.unified_diff().context_radius(3).to_string();
    parse_unified_diff_to_large_diff(
        file_path,
        left_label,
        right_label,
        is_lock_file,
        left_size,
        right_size,
        &unified,
    )
}

pub fn compute_binary_diff(
    file_path: String,
    left_label: String,
    right_label: String,
    is_image: bool,
    left_image_data_url: Option<String>,
    right_image_data_url: Option<String>,
) -> TwoWayDiffData {
    TwoWayDiffData {
        file_path,
        left_label,
        right_label,
        left_content: String::new(),
        right_content: String::new(),
        left_ranges: Vec::new(),
        right_ranges: Vec::new(),
        left_inline: Vec::new(),
        right_inline: Vec::new(),
        changes: Vec::new(),
        is_binary: true,
        is_image,
        left_image_data_url,
        right_image_data_url,
        is_large_file: false,
        is_lock_file: false,
        left_size: 0,
        right_size: 0,
        added_lines: 0,
        deleted_lines: 0,
        total_hunks: 0,
        hunks_truncated: false,
        large_hunks: Vec::new(),
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

pub fn compute_two_way_diff(
    file_path: String,
    left_label: String,
    right_label: String,
    left_content: String,
    right_content: String,
) -> TwoWayDiffData {
    let left_lines = split_lines(&left_content);
    let right_lines = split_lines(&right_content);
    let diff = TextDiff::from_slices(&left_lines, &right_lines);

    let mut left_ranges = Vec::new();
    let mut right_ranges = Vec::new();
    let mut left_inline = Vec::new();
    let mut right_inline = Vec::new();
    let mut changes = Vec::new();

    for op in diff.ops() {
        match *op {
            DiffOp::Equal { .. } => {}
            DiffOp::Delete {
                old_index,
                old_len,
                new_index,
            } => {
                left_ranges.push(DiffRange {
                    start_line: old_index,
                    end_line: old_index + old_len,
                    kind: "deleted".to_string(),
                });
                changes.push(DiffChange {
                    left_start: old_index,
                    left_end: old_index + old_len,
                    right_start: new_index,
                    right_end: new_index,
                    kind: "deleted".to_string(),
                });
            }
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => {
                right_ranges.push(DiffRange {
                    start_line: new_index,
                    end_line: new_index + new_len,
                    kind: "added".to_string(),
                });
                changes.push(DiffChange {
                    left_start: old_index,
                    left_end: old_index,
                    right_start: new_index,
                    right_end: new_index + new_len,
                    kind: "added".to_string(),
                });
            }
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => {
                left_ranges.push(DiffRange {
                    start_line: old_index,
                    end_line: old_index + old_len,
                    kind: "modified".to_string(),
                });
                right_ranges.push(DiffRange {
                    start_line: new_index,
                    end_line: new_index + new_len,
                    kind: "modified".to_string(),
                });
                changes.push(DiffChange {
                    left_start: old_index,
                    left_end: old_index + old_len,
                    right_start: new_index,
                    right_end: new_index + new_len,
                    kind: "modified".to_string(),
                });

                // Compute word-level inline highlights for paired replaced lines
                let paired = old_len.min(new_len).min(200);
                for k in 0..paired {
                    let l_line = left_lines[old_index + k];
                    let r_line = right_lines[new_index + k];
                    if l_line.len() > 2000 || r_line.len() > 2000 {
                        continue;
                    }
                    let word_diff = TextDiff::from_words(l_line, r_line);
                    let mut l_col = 0usize;
                    let mut r_col = 0usize;
                    for change in word_diff.iter_all_changes() {
                        let wlen = utf16_len(change.value());
                        match change.tag() {
                            ChangeTag::Equal => {
                                l_col += wlen;
                                r_col += wlen;
                            }
                            ChangeTag::Delete => {
                                if wlen > 0 {
                                    left_inline.push(InlineSpan {
                                        line: old_index + k,
                                        from_col: l_col,
                                        to_col: l_col + wlen,
                                        kind: "deleted".to_string(),
                                    });
                                }
                                l_col += wlen;
                            }
                            ChangeTag::Insert => {
                                if wlen > 0 {
                                    right_inline.push(InlineSpan {
                                        line: new_index + k,
                                        from_col: r_col,
                                        to_col: r_col + wlen,
                                        kind: "added".to_string(),
                                    });
                                }
                                r_col += wlen;
                            }
                        }
                    }
                }
            }
        }
    }

    TwoWayDiffData {
        file_path,
        left_label,
        right_label,
        left_content,
        right_content,
        left_ranges,
        right_ranges,
        left_inline,
        right_inline,
        changes,
        is_binary: false,
        is_image: false,
        left_image_data_url: None,
        right_image_data_url: None,
        is_large_file: false,
        is_lock_file: false,
        left_size: 0,
        right_size: 0,
        added_lines: 0,
        deleted_lines: 0,
        total_hunks: 0,
        hunks_truncated: false,
        large_hunks: Vec::new(),
    }
}

#[derive(Debug, Clone)]
struct EditSpan {
    base_start: usize,
    base_end: usize,
    new_start: usize,
    new_end: usize,
}

fn split_lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n').collect()
}

fn collect_edits(base: &[&str], side: &[&str]) -> Vec<EditSpan> {
    let diff = TextDiff::from_slices(base, side);
    let mut edits = Vec::new();

    for op in diff.ops() {
        match *op {
            DiffOp::Equal { .. } => {}
            DiffOp::Delete {
                old_index,
                old_len,
                new_index,
            } => edits.push(EditSpan {
                base_start: old_index,
                base_end: old_index + old_len,
                new_start: new_index,
                new_end: new_index,
            }),
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => edits.push(EditSpan {
                base_start: old_index,
                base_end: old_index,
                new_start: new_index,
                new_end: new_index + new_len,
            }),
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => edits.push(EditSpan {
                base_start: old_index,
                base_end: old_index + old_len,
                new_start: new_index,
                new_end: new_index + new_len,
            }),
        }
    }

    edits
}

/// Map a base line index to the corresponding line index in `side`,
/// given the sorted edit spans from `base -> side`.
fn map_base_to_side(base_pos: usize, edits: &[EditSpan], is_end: bool) -> usize {
    let mut offset: isize = 0;
    for e in edits {
        if base_pos < e.base_start {
            break;
        }
        if base_pos > e.base_end {
            offset += (e.new_end as isize - e.new_start as isize)
                - (e.base_end as isize - e.base_start as isize);
        } else if base_pos == e.base_start && base_pos == e.base_end {
            // Pure insertion at base_pos
            return if is_end { e.new_end } else { e.new_start };
        } else if base_pos == e.base_end {
            return e.new_end;
        } else if base_pos == e.base_start {
            return e.new_start;
        } else {
            return if is_end { e.new_end } else { e.new_start };
        }
    }
    (base_pos as isize + offset).max(0) as usize
}

fn overlaps(a: &EditSpan, b: &EditSpan) -> bool {
    if a.base_start == a.base_end && b.base_start == b.base_end {
        return a.base_start == b.base_start;
    }
    if a.base_start == a.base_end {
        return a.base_start >= b.base_start && a.base_start <= b.base_end;
    }
    if b.base_start == b.base_end {
        return b.base_start >= a.base_start && b.base_start <= a.base_end;
    }
    a.base_start < b.base_end && b.base_start < a.base_end
}

fn slice_text(lines: &[&str], start: usize, end: usize) -> String {
    if start >= end || start >= lines.len() {
        return String::new();
    }
    let clamped_end = end.min(lines.len());
    lines[start..clamped_end].join("\n")
}

pub fn compute_three_way(
    file_path: String,
    base: String,
    ours: String,
    theirs: String,
) -> ThreeWayMergeData {
    let base_lines = split_lines(&base);
    let ours_lines = split_lines(&ours);
    let theirs_lines = split_lines(&theirs);

    let ours_edits = collect_edits(&base_lines, &ours_lines);
    let theirs_edits = collect_edits(&base_lines, &theirs_lines);

    let mut hunks = Vec::new();
    let mut i = 0;
    let mut j = 0;
    let mut next_id = 0;

    while i < ours_edits.len() || j < theirs_edits.len() {
        let pick_ours = match (ours_edits.get(i), theirs_edits.get(j)) {
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (Some(o), Some(t)) => {
                o.base_start < t.base_start
                    || (o.base_start == t.base_start && o.base_end <= t.base_end)
            }
            (None, None) => break,
        };

        let mut region_start;
        let mut region_end;
        let mut has_ours = false;
        let mut has_theirs = false;

        if pick_ours {
            let o = &ours_edits[i];
            region_start = o.base_start;
            region_end = o.base_end;
            has_ours = true;
            i += 1;
        } else {
            let t = &theirs_edits[j];
            region_start = t.base_start;
            region_end = t.base_end;
            has_theirs = true;
            j += 1;
        }

        // Expand region to include all transitively overlapping edits from either side
        loop {
            let mut expanded = false;
            let current_region = EditSpan {
                base_start: region_start,
                base_end: region_end,
                new_start: 0,
                new_end: 0,
            };

            if let Some(o) = ours_edits.get(i) {
                if overlaps(&current_region, o) {
                    region_start = region_start.min(o.base_start);
                    region_end = region_end.max(o.base_end);
                    has_ours = true;
                    i += 1;
                    expanded = true;
                }
            }

            let current_region = EditSpan {
                base_start: region_start,
                base_end: region_end,
                new_start: 0,
                new_end: 0,
            };

            if let Some(t) = theirs_edits.get(j) {
                if overlaps(&current_region, t) {
                    region_start = region_start.min(t.base_start);
                    region_end = region_end.max(t.base_end);
                    has_theirs = true;
                    j += 1;
                    expanded = true;
                }
            }

            if !expanded {
                break;
            }
        }

        let ours_start = map_base_to_side(region_start, &ours_edits, false);
        let ours_end = map_base_to_side(region_end, &ours_edits, true);
        let theirs_start = map_base_to_side(region_start, &theirs_edits, false);
        let theirs_end = map_base_to_side(region_end, &theirs_edits, true);

        let base_text = slice_text(&base_lines, region_start, region_end);
        let ours_text = slice_text(&ours_lines, ours_start, ours_end);
        let theirs_text = slice_text(&theirs_lines, theirs_start, theirs_end);

        let kind = match (has_ours, has_theirs) {
            (true, false) => HunkKind::OursOnly,
            (false, true) => HunkKind::TheirsOnly,
            (true, true) => {
                if ours_text == theirs_text {
                    HunkKind::BothSame
                } else {
                    HunkKind::Conflict
                }
            }
            (false, false) => continue,
        };

        hunks.push(MergeHunk {
            id: next_id,
            kind,
            base_start: region_start,
            base_end: region_end,
            ours_start,
            ours_end,
            theirs_start,
            theirs_end,
            base_text,
            ours_text,
            theirs_text,
        });
        next_id += 1;
    }

    ThreeWayMergeData {
        file_path,
        base,
        ours,
        theirs,
        hunks,
    }
}
