import { en } from '@/lib/locales/en';
import { useI18n } from '@/lib/i18n';

/** Translate when the label is an i18n key, otherwise show it as-is. */
export function useLabel() {
  const { t } = useI18n();
  return (label: string) => (label in en ? t(label as keyof typeof en) : label);
}
