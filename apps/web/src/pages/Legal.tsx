import { useTranslation } from "react-i18next";
import { useSeo } from "../lib/seo";
import { Card } from "../components/ui";

const SECTIONS = { terms: ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"], privacy: ["s1", "s2", "s3", "s4", "s5", "s6"] } as const;

export function LegalPage({ doc }: { doc: "terms" | "privacy" }) {
  const { t } = useTranslation();
  useSeo({ title: `${doc === "terms" ? "Terms of use" : "Privacy policy"} | Hypeline`, path: `/${doc}` });
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-3xl font-extrabold tracking-tight">{t(`legal.${doc}.title`)}</h1>
        <p className="mt-1 text-sm text-fg-3">{t("legal.updated", { date: "December 3, 2026" })}</p>
      </div>
      <Card className="space-y-6 p-6 sm:p-8">
        <p className="rounded-2xl bg-warn-soft p-4 text-sm text-warn">{t("legal.devnet")}</p>
        {SECTIONS[doc].map((s, i) => (
          <section key={s}>
            <h2 className="mb-1.5 font-extrabold">
              {i + 1}. {t(`legal.${doc}.${s}t`)}
            </h2>
            <p className="text-sm leading-relaxed text-fg-2">{t(`legal.${doc}.${s}`)}</p>
          </section>
        ))}
      </Card>
    </div>
  );
}
