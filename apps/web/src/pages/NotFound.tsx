import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, EmptyState } from "../components/ui";

export function NotFound() {
  const { t } = useTranslation();
  return (
    <EmptyState
      title={<span className="text-lg font-bold text-fg">404 · {t("common.notFound")}</span>}
      action={
        <Link to="/">
          <Button variant="secondary">{t("common.home")}</Button>
        </Link>
      }
    />
  );
}
