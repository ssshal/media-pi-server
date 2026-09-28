import { adsBannerUrl } from "../lib/api";
import type { AdsBanner as AdsBannerData } from "../lib/types";

/**
 * The ad image under the home page hero.
 *
 * Three rules shape this component, all of them deliberate:
 *
 *   1. The image is shown exactly as uploaded. There is no gradient, no scrim
 *      and no darkening layer over it — the whole point of the slot is that an
 *      admin's artwork appears on the page unchanged.
 *   2. It is not full-bleed. The site's own horizontal padding is applied, and
 *      the image is additionally capped and centred, so it reads as a banner
 *      sitting on the page rather than as another edge-to-edge hero.
 *   3. It keeps its original aspect ratio. The numbers come from the server
 *      (recorded when the file was written), so the correct amount of space is
 *      reserved before the image arrives and the layout does not jump.
 *
 * With no banner uploaded the parent renders nothing at all; this component is
 * never asked to draw a placeholder.
 */
export default function AdsBanner({ banner }: { banner: AdsBannerData }) {
  const { width, height } = banner;

  // Only trust the stored numbers once they describe a real image; a row written
  // by an older version, or a hand-edited one, must not produce a broken ratio.
  const hasRatio = width > 0 && height > 0;
  const ratio = hasRatio ? width / height : 16 / 9;

  return (
    <section
      className="relative z-10 px-4 pt-10 sm:px-6 lg:px-10"
      aria-label="Advertisement"
    >
      <div className="mx-auto w-full" style={{ maxWidth: "min(1100px, 100%)" }}>
        <img
          src={adsBannerUrl(banner)}
          alt=""
          // Intrinsic dimensions are declared as well as the CSS ratio: the
          // browser then reserves the right box on the very first layout pass,
          // before a single byte of the image has been downloaded.
          width={hasRatio ? width : undefined}
          height={hasRatio ? height : undefined}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="block h-auto w-full rounded-[18px] border border-stroke object-cover shadow-card"
          style={{
            aspectRatio: `${ratio}`,
            // A very tall upload is contained rather than allowed to push the
            // library off the first screen. `object-cover` crops in that one
            // case instead of letterboxing, which would reintroduce exactly the
            // dark bars this widget is meant to avoid.
            maxHeight: "min(70vh, 560px)"
          }}
        />
      </div>
    </section>
  );
}
