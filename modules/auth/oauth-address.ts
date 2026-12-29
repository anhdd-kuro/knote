// Where the apps that connect by signing in (#1862, modules/auth/oauth.ts)
// find this instance, and whether they may: what modules/auth/api-tokens.ts
// asks of a connection. A file of its own, because oauth.ts reads the tokens
// and the tokens ask this.
import { appUrl } from "@/modules/platform/app-url";
import { instanceSettings } from "@/modules/instance/instance-settings";
import { isLoopback } from "./oauth-clients";

export const issuer = () => new URL(appUrl()).origin;
export const mcpResource = () => `${issuer()}/api/mcp`;
// The specification wants https for everything here; without it (except on
// the machine itself) there is no signing in for apps.
export const secureAddress = () => {
  const url = new URL(appUrl());
  return url.protocol === "https:" || isLoopback(url);
};
export const connectedAppsOn = async () => secureAddress() && (await instanceSettings()).connectedApps;
// Whether a connection's tokens and links work now (modules/auth/api-tokens.ts).
export const connectionWorks = async (resource: string) => resource === mcpResource() && (await connectedAppsOn());
