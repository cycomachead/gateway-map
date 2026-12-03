import { defineConfig } from 'vite';
import { buildingData } from './tools/site-data/vite-plugin.ts';

// GitHub Pages serves project sites from a sub-path (here https://mball.co/gateway-map/).
// The deploy workflow sets BASE_PATH=/<repo>/; local dev and preview keep '/'.
const superconductorPreviewHost = process.env.AGENT_WEB_HOST;

export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  // data/*.yaml → the building the site draws, checked and bundled (plus a page per floor).
  plugins: [buildingData()],
  server: {
    // Allow Superconductor's routed preview host while keeping Vite's default local-host checks.
    allowedHosts: superconductorPreviewHost ? [superconductorPreviewHost] : [],
  },
});
