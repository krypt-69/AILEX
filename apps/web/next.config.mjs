/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: [
    "@ailex/nvl-schema",
    "@ailex/lpf-types",
    "@ailex/renderer",
    "@ailex/timeline-engine",
    "@ailex/timeline-normalizer",
    "@ailex/audio-clock",
    "@ailex/audio-player",
    "@ailex/lpf-packager",
    "@ailex/asset-processor",
    "@ailex/ai-generator",
    "@ailex/lesson-pipeline",
    "@ailex/design-system",
    "@ailex/layout",
  ],
  webpack: (config, { isServer }) => {
    // Workspace packages use extension-ful ESM imports ("./foo.js" pointing at
    // foo.ts). TypeScript resolves via moduleResolution=Bundler; webpack needs
    // extensionAlias. Try .ts/.tsx before .js so workspace .ts wins over .js.
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".jsx": [".tsx", ".jsx"],
    };
    // Client bundles must not attempt to bundle Node-only modules from the
    // server-side pipeline package. Fallback to false so webpack does not
    // panic if a stray import slips through.
    if (!isServer) {
      config.resolve.fallback = {
        ...(config.resolve.fallback ?? {}),
        fs: false,
        path: false,
        crypto: false,
        os: false,
      };
    }
    return config;
  },
  experimental: {
    externalDir: true,
  },
};
export default nextConfig;
