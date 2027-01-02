// The head of a public page (#1127, modules/publishing/publication-meta.ts brandHead): the
// logo of the workspace, the host or the instance, without one its name,
// and only an instance that has neither shows K-Note.
import { cn } from "@/modules/ui/cn";
import { DEFAULT_APP_NAME } from "@/modules/publishing/web-manifest";

export type BrandHead = { logo: string | null; name: string };

// The logo or the name alone, for a page with a head of its own (app/not-found.tsx).
export function PublicBrandName({ brand }: { brand: BrandHead }) {
  const name = brand.name || DEFAULT_APP_NAME;
  return brand.logo ? <img className="public-brand-logo" src={brand.logo} alt={name} /> : <>{name}</>;
}

// `place`: what the page is ("Vorlagen"), after the name.
export function PublicBrand({ brand, href = "/", place }: { brand: BrandHead; href?: string; place?: string }) {
  return (
    <a href={href} className={cn("public-brand flex items-center gap-fixed-8 [font-weight:700]", !!brand.logo && "public-logo")}>
      <PublicBrandName brand={brand} />
      {place && (
        <>
          {" "}
          <span className="muted">/ {place}</span>
        </>
      )}
    </a>
  );
}
