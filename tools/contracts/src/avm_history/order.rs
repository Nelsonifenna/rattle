//! A send must precede its delivery. An edge lies on a cycle exactly when
//! its endpoints belong to the same strongly connected component.

// Kosaraju's two passes use explicit stacks. Block indices identify vertices
// within this capture. Their numeric order has no protocol meaning.
pub(super) fn components(
    blocks: usize,
    edges: impl IntoIterator<Item = (usize, usize)>,
) -> Vec<usize> {
    let mut next = vec![vec![]; blocks];
    let mut prev = vec![vec![]; blocks];
    for (from, to) in edges {
        next[from].push(to);
        prev[to].push(from);
    }

    let mut seen = vec![false; blocks];
    let mut finished = Vec::with_capacity(blocks);
    let mut stack = Vec::new();
    for root in 0..blocks {
        stack.push((root, false));
        while let Some((block, leaving)) = stack.pop() {
            if leaving {
                finished.push(block);
            } else if !seen[block] {
                seen[block] = true;
                stack.push((block, true));
                stack.extend(next[block].iter().map(|&to| (to, false)));
            }
        }
    }

    let mut component = vec![usize::MAX; blocks];
    let mut pending = Vec::new();
    for root in finished.into_iter().rev() {
        pending.push(root);
        while let Some(block) = pending.pop() {
            if component[block] == usize::MAX {
                component[block] = root;
                pending.extend(&prev[block]);
            }
        }
    }
    component
}

#[test]
fn check_every_four_block_graph_against_transitive_closure() {
    let pairs = (0..4)
        .flat_map(|from| (0..4).map(move |to| (from, to)))
        .filter(|(from, to)| from != to)
        .collect::<Vec<_>>();
    for mask in 0..1 << pairs.len() {
        let mut edges = Vec::new();
        let mut paths = [[false; 4]; 4];
        for (i, &(from, to)) in pairs.iter().enumerate() {
            if mask & (1 << i) != 0 {
                edges.push((from, to));
                paths[from][to] = true;
            }
        }
        for via in 0..4 {
            for &(from, to) in &pairs {
                paths[from][to] |= paths[from][via] && paths[via][to];
            }
        }
        let group = components(4, edges.iter().copied());
        for &(from, to) in &edges {
            assert_eq!(group[from] == group[to], paths[to][from], "{edges:?}");
        }
    }
}
