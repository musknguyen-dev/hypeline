import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ExternalLink, X } from "lucide-react";

const isMobile = () => typeof window !== "undefined" && window.matchMedia("(max-width: 767px), (pointer: coarse) and (max-width: 1024px)").matches;

const embedUrl = (id: string) =>
  `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&playsinline=1&fs=1`;

interface Playing {
  id: string;
  title: string;
  mobile: boolean;
}

/**
 * In-app YouTube player.
 * - Desktop: a popup over a dimmed backdrop.
 * - Mobile: straight to full screen (requested inside the tap, as browsers
 *   require); where the page cannot go full screen (iPhone Safari) the player
 *   still covers the whole viewport.
 */
export function useVideoPlayer() {
  const [playing, setPlaying] = useState<Playing | null>(null);

  const open = useCallback((id: string, title: string) => {
    const mobile = isMobile();
    if (mobile) {
      const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
      try {
        const p = el.requestFullscreen?.({ navigationUI: "hide" }) ?? el.webkitRequestFullscreen?.();
        if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => {});
      } catch {
        /* not supported: the overlay still fills the screen */
      }
    }
    setPlaying({ id, title, mobile });
  }, []);

  const close = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setPlaying(null);
  }, []);

  const element = playing ? <PlayerOverlay playing={playing} onClose={close} /> : null;
  return { open, close, element };
}

function PlayerOverlay({ playing, onClose }: { playing: Playing; onClose: () => void }) {
  const { t } = useTranslation();

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // leaving full screen with the system back gesture / Esc closes the player too
    const fs = () => {
      if (playing.mobile && !document.fullscreenElement) onClose();
    };
    window.addEventListener("keydown", key);
    document.addEventListener("fullscreenchange", fs);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("fullscreenchange", fs);
      document.body.style.overflow = prev;
    };
  }, [onClose, playing.mobile]);

  const watchUrl = `https://www.youtube.com/watch?v=${playing.id}`;

  if (playing.mobile)
    return createPortal(
      <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black" role="dialog" aria-modal="true" aria-label={playing.title}>
        <iframe
          src={embedUrl(playing.id)}
          title={playing.title}
          className="aspect-video max-h-full w-full"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
        <button
          onClick={onClose}
          aria-label={t("common.close")}
          className="absolute left-3 grid size-10 place-items-center rounded-full bg-white/15 text-white ring-1 ring-white/25 backdrop-blur-md active:scale-95"
          style={{ top: "max(12px, env(safe-area-inset-top))" }}
        >
          <X className="size-5" />
        </button>
      </div>,
      document.body,
    );

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-label={playing.title}>
      <div className="player-backdrop absolute inset-0 bg-black/75 backdrop-blur-md" onClick={onClose} />
      <div className="player-pop relative w-full max-w-5xl">
        <div className="mb-3 flex items-center justify-between gap-4 text-white">
          <div className="min-w-0 truncate text-sm font-semibold opacity-90">{playing.title}</div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={watchUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-xs font-semibold ring-1 ring-white/20 backdrop-blur-md transition hover:bg-white/20"
            >
              YouTube <ExternalLink className="size-3.5" />
            </a>
            <button
              onClick={onClose}
              aria-label={t("common.close")}
              className="grid size-9 place-items-center rounded-full bg-white/10 ring-1 ring-white/20 backdrop-blur-md transition hover:bg-white/20"
            >
              <X className="size-5" />
            </button>
          </div>
        </div>
        <div className="overflow-hidden rounded-[22px] bg-black shadow-[0_40px_120px_-20px_rgba(0,0,0,0.8)] ring-1 ring-white/10">
          <iframe
            src={embedUrl(playing.id)}
            title={playing.title}
            className="aspect-video w-full"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
