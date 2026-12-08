// A profile customises the one app for a use case (replaces the old pixiv_* fork).
// Select with `electron . --profile=pixiv` or the VIEWER_PROFILE environment variable.

const PROFILES = {
    default: {
        sorting_methods: null, // null = all
        default_sorting_method: 'SORTING_METHOD_NONE',
        web_security: true,
    },
    pixiv: {
        sorting_methods: [
            'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
            'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME',
        ],
        default_sorting_method: 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
        web_security: false,
    },
};

function get_profile_name(argv, env) {
    const arg = (argv || []).find((a) => a.startsWith('--profile='));
    const name = arg ? arg.slice('--profile='.length) : (env || {}).VIEWER_PROFILE;
    return PROFILES[name] ? name : 'default';
}

function get_profile(name) {
    return Object.assign({ name: PROFILES[name] ? name : 'default' }, PROFILES[name] || PROFILES.default);
}

module.exports = { PROFILES, get_profile_name, get_profile };
