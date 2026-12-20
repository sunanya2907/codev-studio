// Pictures of the site: the owner's own image when there is one, else the stock photo chosen for this slot when the site was
// built (with its required credit), else a generated picture in the site's colours, so there is never a broken or empty image.
// Written by Build_Core, not by the AI.
//   <SmartImage slot="hero" src={settings["hero.image"]} alt="Fresh sweets on a plate" className="aspect-[16/9] w-full" priority />
import { siteImage, type ImageSlot } from "@/lib/site-images";

type Props = { slot: ImageSlot; src?: string | null; alt?: string; className?: string; priority?: boolean; credit?: boolean };

const usable = (s: string | null | undefined) => typeof s === "string" && (/^https:\/\/[^\s"'<>]+$/.test(s) || /^data:image\/(png|jpeg|gif|webp);base64,/.test(s) || s.startsWith("/"));

export default function SmartImage({ slot, src, alt, className = "", priority = false, credit = true }: Props) {
  const own = usable(src) ? String(src) : null;
  const img = siteImage(slot);
  const url = own ?? img.src;
  const text = alt ?? img.alt;
  return (
    <figure className={"relative overflow-hidden rounded-theme bg-muted " + className}>
      <img src={url} alt={text} loading={priority ? "eager" : "lazy"} decoding="async" fetchPriority={priority ? "high" : undefined} className="h-full w-full object-cover" />
      {!own && credit && img.credit && (
        <figcaption className="absolute bottom-1 right-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] leading-tight text-white">
          Photo:{" "}
          <a href={img.credit.url} target="_blank" rel="noopener noreferrer" className="underline">
            {img.credit.name}
          </a>{" "}
          /{" "}
          <a href={img.credit.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">
            {img.credit.source}
          </a>
        </figcaption>
      )}
    </figure>
  );
}
