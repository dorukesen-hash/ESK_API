const js = require('@eslint/js')
const globals = require('globals')

module.exports = [
    { ignores: ['node_modules/**'] },
    js.configs.recommended,
    {
        files: ['**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'commonjs',
            globals: { ...globals.node },
        },
        rules: {
            // `const { dropped, ...kept } = obj` is how fields are left out on purpose.
            'no-unused-vars': ['error', { ignoreRestSiblings: true }],
            // Existing rethrows drop the cause; adding it is a code change, not a lint fix.
            'preserve-caught-error': 'warn',
            // Dead initial values (e.g. `let x = ''` before a try); harmless, left as written.
            'no-useless-assignment': 'warn',
        },
    },
]
