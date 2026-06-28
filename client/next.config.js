/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false, // Yjs providers double-init awkwardly under StrictMode in dev
}
module.exports = nextConfig
