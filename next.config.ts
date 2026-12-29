import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    "/*": [
      "./scripts/read-nalto-import-payments.php",
      "./scripts/read-nalto-ananas-stock.php",
      "./scripts/read-import-invoice.mjs",
      "./node_modules/pdfjs-dist/legacy/build/pdf*.mjs",
      "./node_modules/@napi-rs/canvas/**/*",
      "./node_modules/@napi-rs/canvas-*/**/*",
    ],
  },
  experimental: {
    cpus: 1,
    serverActions: {
      bodySizeLimit: "55mb",
    },
  },
};

export default nextConfig;
