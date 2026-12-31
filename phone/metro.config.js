const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const software = path.resolve(__dirname, "..");

// The page and the bridge to it are part of the software. Only the bridge runs out here.
config.watchFolders = [path.join(software, "boopler/phone")];
config.resolver.nodeModulesPaths = [path.join(__dirname, "node_modules")];
config.resolver.disableHierarchicalLookup = true;
config.resolver.assetExts = [...config.resolver.assetExts, "html"];

module.exports = config;
