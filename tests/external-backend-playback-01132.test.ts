// 0.11.32 — Couch detail Play with an external backend must launch the
// external player or fall back to the embedded player with a toast, never
// a dead button with just a status line. The pure routing decision is
// covered in tests/player-runtime.test.ts; these tests cover the
// launch / failure / fallback branches of the shared helper.

/**
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const harness = vi.hoisted(() => ({
  backend: "artplayer",
  externalAvailable: true,
  launch: vi.fn(
    async (_src: string, _options?: Record<string, unknown>) => ({
      pid: 1,
      reused: false,
    }),
  ),
  toasts: [] as Array<Record<string, unknown>>,
  toastErrors: [] as string[],
}));

vi.mock("@/scripts/lib/player-runtime.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/scripts/lib/player-runtime.ts")>();
  return {
    ...actual,
    get externalPlayersAvailable() {
      return harness.externalAvailable;
    },
    getExternalLauncher: (kind: string) => ({
      kind,
      path: "",
      launch: async (src: string, options?: Record<string, unknown>) =>
        harness.launch(src, options),
    }),
  };
});

vi.mock("@/scripts/lib/app-settings.js", () => ({
  getPlayerBackend: () => harness.backend,
  getPlayerPath: () => "",
  getExternalPlayerPref: () => "ask",
  PLAYER_BACKEND_EVENT: "player-backend-changed",
  EXTERNAL_PLAYER_BACKENDS: ["mpv", "vlc"],
  DEFAULT_PLAYER_BACKEND: "artplayer",
  getRememberedAndroidPlayer: () => null,
  setRememberedAndroidPlayer: () => {},
  clearRememberedAndroidPlayer: () => {},
}));

vi.mock("@/scripts/lib/log.js", () => ({
  log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  redactUrl: (url: string) => url,
}));

vi.mock("@/scripts/lib/toast.js", () => ({
  toast: (options: Record<string, unknown>) => {
    harness.toasts.push(options);
  },
  toastError: (message: string) => {
    harness.toastErrors.push(message);
  },
}));

vi.mock("@/scripts/lib/i18n.js", () => ({
  t: (key: string) => key,
  LOCALE_EVENT: "locale-changed",
}));

vi.mock("@/scripts/lib/player-picker-dialog.ts", () => ({
  openAndroidPlayerPicker: vi.fn(),
}));

vi.mock("@/scripts/lib/external-player-choice-dialog.ts", () => ({
  pickExternalPlayer: vi.fn(),
}));

import { resolveExternalBackendPlayback } from "@/scripts/lib/external-player-button";
import {
  PlayerNotConfiguredError,
  PlayerLaunchError,
} from "@/scripts/lib/player-runtime.ts";

const SRC = "https://provider.invalid/movie/user/pass/42.avi";

beforeEach(() => {
  harness.backend = "artplayer";
  harness.externalAvailable = true;
  harness.launch = vi.fn(async (_src: string, _options?: Record<string, unknown>) => ({ pid: 1, reused: false }));
  harness.toasts = [];
  harness.toastErrors = [];
});

describe("resolveExternalBackendPlayback (0.11.32)", () => {
  it("an embedded backend mounts as-is with no launch attempted", async () => {
    const backend = await resolveExternalBackendPlayback(
      SRC,
      0,
      "[xt:test]",
    );
    expect(backend).toBe("artplayer");
    expect(harness.launch).not.toHaveBeenCalled();
    expect(harness.toasts).toHaveLength(0);
    expect(harness.toastErrors).toHaveLength(0);
  });

  it("an external backend launches out of process and returns 'launched'", async () => {
    harness.backend = "vlc";
    const backend = await resolveExternalBackendPlayback(
      SRC,
      42,
      "[xt:test]",
    );
    expect(backend).toBe("launched");
    expect(harness.launch).toHaveBeenCalledTimes(1);
    expect(harness.launch).toHaveBeenCalledWith(SRC, { resumeSeconds: 42 });
    expect(harness.toasts).toHaveLength(1);
    expect(harness.toastErrors).toHaveLength(0);
  });

  it("an unconfigured external player falls back to the default backend with a toast", async () => {
    harness.backend = "vlc";
    harness.launch = vi.fn(async () => {
      throw new PlayerNotConfiguredError("vlc");
    });
    const backend = await resolveExternalBackendPlayback(
      SRC,
      0,
      "[xt:test]",
    );
    expect(backend).toBe("artplayer");
    expect(harness.toastErrors).toHaveLength(1);
  });

  it("a failed external launch falls back to the default backend with a toast", async () => {
    harness.backend = "mpv";
    harness.launch = vi.fn(async () => {
      throw new PlayerLaunchError("NOT_FOUND:mpv", "NOT_FOUND", "mpv", "");
    });
    const backend = await resolveExternalBackendPlayback(
      SRC,
      0,
      "[xt:test]",
    );
    expect(backend).toBe("artplayer");
    expect(harness.toastErrors).toHaveLength(1);
  });

  it("an external backend the platform cannot launch falls back without a launch attempt", async () => {
    harness.backend = "vlc";
    harness.externalAvailable = false;
    const backend = await resolveExternalBackendPlayback(
      SRC,
      0,
      "[xt:test]",
    );
    expect(backend).toBe("artplayer");
    expect(harness.launch).not.toHaveBeenCalled();
    expect(harness.toastErrors).toHaveLength(0);
  });
});
