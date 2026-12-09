// Stores for the per-user data files in user_data/, as plain text tables (see table_text.js):
//   blacklist.tsv     <iso time>  <image|directory>  <path>
//   sort_memory.tsv   <directory>  <sorting method>
// An older .json file is converted once and kept as .json.bak.

const fs = require('fs');
const { parse_table, format_table } = require('./table_text');

function migrate_json(filepath, convert) {
    const legacy = filepath.replace(/\.[^./\\]+$/, '.json');
    if (fs.existsSync(filepath) || legacy === filepath || !fs.existsSync(legacy)) { return; }
    try {
        fs.writeFileSync(filepath, convert(JSON.parse(fs.readFileSync(legacy, 'utf8'))));
        fs.renameSync(legacy, legacy + '.bak');
    } catch (error) {
        console.log('cannot convert', legacy, error);
    }
}

const BLACKLIST_HEADER = [
    'blacklisted images and directories (hidden everywhere; remove a line to undo it)',
    'time (UTC)<TAB>kind (image or directory)<TAB>path',
];

function blacklist_to_text(entries) {
    return format_table(entries.map((e) => [e.added || '-', e.kind, e.path]), BLACKLIST_HEADER);
}

function blacklist_store(filepath) {
    return {
        load() {
            migrate_json(filepath, (entries) => blacklist_to_text(
                require('./blacklist').create_blacklist({ load: () => entries, save() { } }).list()));
            if (!fs.existsSync(filepath)) { return []; }
            return parse_table(fs.readFileSync(filepath, 'utf8'), 3).map(([added, kind, path]) => ({ added: added === '-' ? '' : added, kind, path }));
        },
        save(entries) {
            fs.mkdirSync(require('path').dirname(filepath), { recursive: true });
            fs.writeFileSync(filepath, blacklist_to_text(entries));
        },
    };
}

const SORT_HEADER = [
    'sorting method remembered per directory (applies to everything below it too)',
    'directory<TAB>sorting method',
];

const sort_memory_to_text = (map) => format_table(Object.entries(map).map(([dir, method]) => [dir, method]), SORT_HEADER);

function sort_memory_store(filepath) {
    return {
        load() {
            migrate_json(filepath, (map) => sort_memory_to_text(map));
            if (!fs.existsSync(filepath)) { return {}; }
            const map = {};
            for (const [dir, method] of parse_table(fs.readFileSync(filepath, 'utf8'), 2)) {
                if (method) { map[dir] = method; }
            }
            return map;
        },
        save(map) {
            fs.mkdirSync(require('path').dirname(filepath), { recursive: true });
            fs.writeFileSync(filepath, sort_memory_to_text(map));
        },
    };
}

module.exports = { blacklist_store, sort_memory_store, blacklist_to_text };
