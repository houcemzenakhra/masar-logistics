import { t } from "@/lib/i18n";
import { Badge } from "./ui";

export const KYC_BADGE = { none: ["Not verified", "neutral"], submitted: ["Papers to check", "info"], approved: ["Verified", "success"], rejected: ["Papers refused", "danger"] } as const;

export const KycBadge = ({ status }: { status: keyof typeof KYC_BADGE }) => <Badge tone={KYC_BADGE[status][1]}>{t(KYC_BADGE[status][0])}</Badge>;
