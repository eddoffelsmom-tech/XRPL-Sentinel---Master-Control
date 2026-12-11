import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // xrpl pulls in native-ish/ws deps; keep it out of the bundler (only instrumentation loads it).
  serverExternalPackages: ["xrpl"],
};

export default nextConfig;
