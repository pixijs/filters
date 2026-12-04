import config from './node_modules/@pixi/extension-scripts/lib/configs/jest.mjs';

export default {
    ...config,
    transform: {
        '\\.(vert|frag|wgsl)$': '<rootDir>/test/mocks/raw.cjs',
    },
    moduleNameMapper: {
        // pixi.js 8 requires the ESM-only earcut, which filters never use
        '^earcut$': '<rootDir>/test/mocks/earcut.js',
    },
};
