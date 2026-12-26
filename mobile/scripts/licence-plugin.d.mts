import type { Plugin } from "vite";

export function packageLicences(): Plugin;
export function refused(name: string, licences: { licence: string; text: string }[]): string | undefined;
