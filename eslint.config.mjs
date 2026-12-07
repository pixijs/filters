import pixiConfig from '@pixi/eslint-config';

export default [
    ...pixiConfig,
    {
        // Demo code relies on aliasing `this` inside callbacks
        files: ['examples/**'],
        rules: { '@typescript-eslint/no-this-alias': 'off' },
    },
    {
        // Node scripts run as CommonJS
        files: ['scripts/**'],
        rules: { '@typescript-eslint/no-require-imports': 'off' },
    },
    {
        // Tests are excluded from tsconfig
        ignores: ['**/test/**'],
    },
];
