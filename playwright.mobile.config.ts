import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  projects: [{ name: "mobile", use: { ...devices["iPhone 13"] } }],
});
