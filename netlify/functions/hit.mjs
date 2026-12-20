// Netlify Function: /api/hit (privacy-friendly page view counter). See ../lib/stats.js.
import { getStore } from "@netlify/blobs";
import { createApp } from "../lib/app.js";
import { blobsKv } from "../lib/kv.js";

const app = createApp({
  env: process.env,
  fetch: (...args) => fetch(...args),
  now: () => Date.now(),
  getKv: () => blobsKv(getStore({ name: "aicrazed-admin", consistency: "strong" })),
});

export default async (req, context) => app(req, context);

export const config = { path: "/api/hit" };
