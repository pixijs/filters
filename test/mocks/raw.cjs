// Loads shader sources as strings (jest-raw-loader is incompatible with Jest 29)
module.exports = {
    process: (source) => ({ code: `module.exports = ${JSON.stringify(source)};` }),
};
