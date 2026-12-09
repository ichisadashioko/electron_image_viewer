// A tiny plain text table format for the files in user_data/: easy to edit by hand.
//
//   # comment lines and blank lines are ignored
//   column one<TAB>column two<TAB>the rest of the line
//
// Columns are separated by a tab or by two or more spaces (single spaces stay inside a column).
// The last column takes the remainder of the line, so it may contain anything.

const SEPARATOR = /\t| {2,}/;

/** Split one line into at most `max_columns` columns. */
function split_columns(line, max_columns) {
    const columns = [];
    let rest = line.trim();
    while (columns.length < max_columns - 1) {
        const match = SEPARATOR.exec(rest);
        if (match == null) { break; }
        columns.push(rest.slice(0, match.index));
        rest = rest.slice(match.index + match[0].length).replace(/^[\t ]+/, '');
    }
    columns.push(rest);
    return columns;
}

/** @returns {string[][]} one array of columns per data line */
function parse_table(text, max_columns) {
    const rows = [];
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (line === '' || line.startsWith('#')) { continue; }
        rows.push(split_columns(line, max_columns));
    }
    return rows;
}

/** Rows -> file text (tab separated) with a leading comment block. */
function format_table(rows, comment_lines = []) {
    const header = comment_lines.map((l) => `# ${l}`);
    return header.concat(rows.map((row) => row.join('\t'))).join('\n') + '\n';
}

module.exports = { split_columns, parse_table, format_table };
