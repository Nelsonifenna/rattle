/// Apply canonical data patches to a previous data image.
///
/// Patch output is only valid when the previous canonical image exceeds the
/// 65,536-byte FullReplace boundary. Patches are `(offset, replacement)` pairs
/// and must be ordered, nonempty, disjoint, and wholly within `data`.
pub fn apply(
    previous_image_size: usize,
    data: &[u8],
    patches: &[(usize, Vec<u8>)],
) -> Result<Vec<u8>, &'static str> {
    if previous_image_size <= 65_536 {
        return Err("patch mode requires previous image larger than 65536 bytes");
    }

    let mut result = data.to_vec();
    let mut previous_end = 0usize;
    for (index, (offset, replacement)) in patches.iter().enumerate() {
        if replacement.is_empty() {
            return Err("empty patch range");
        }
        let end = offset
            .checked_add(replacement.len())
            .ok_or("patch range overflow")?;
        if end > result.len() {
            return Err("patch out of bounds");
        }
        if index > 0 && *offset < previous_end {
            return Err("patches overlap or are out of order");
        }
        result[*offset..end].copy_from_slice(replacement);
        previous_end = end;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::apply;

    #[test]
    fn patch_mode_boundary_and_reconstruction() {
        assert!(apply(65_535, b"abcd", &[]).is_err());
        assert!(apply(65_536, b"abcd", &[]).is_err());
        assert_eq!(
            apply(65_537, b"abcd", &[(1, b"XY".to_vec())]).unwrap(),
            b"aXYd"
        );
    }

    #[test]
    fn rejects_overlap_and_out_of_order_without_mutating_input() {
        let original = b"abcdef";
        assert!(
            apply(
                65_537,
                original,
                &[(1, b"XYZ".to_vec()), (3, b"q".to_vec())]
            )
            .is_err()
        );
        assert!(apply(65_537, original, &[(4, b"q".to_vec()), (1, b"z".to_vec())]).is_err());
        assert_eq!(original, b"abcdef");
    }

    #[test]
    fn rejects_empty_and_out_of_bounds_ranges() {
        assert!(apply(65_537, b"abc", &[(1, Vec::new())]).is_err());
        assert!(apply(65_537, b"abc", &[(2, b"xy".to_vec())]).is_err());
        assert!(apply(65_537, b"abc", &[(usize::MAX, b"x".to_vec())]).is_err());
    }
}
