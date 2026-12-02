import { t } from "@lingui/core/macro";

interface CardTicketFields {
  cardNumber: number | null;
  githubRepository: string | null;
  githubIssueNumber: number | null;
  githubPrNumber?: number | null;
}

export function formatCardTicket(
  card: CardTicketFields,
  cardPrefix: string | null,
  includeRepository = false,
) {
  if (card.githubRepository && card.githubIssueNumber != null) {
    const repository = includeRepository
      ? card.githubRepository.split("/").pop()
      : "";
    const number = `${repository ?? ""}#${card.githubIssueNumber}`;
    const label =
      !includeRepository && card.githubPrNumber != null
        ? `${number} · ${t`PR #${card.githubPrNumber}`}`
        : number;
    return { number, label };
  }

  const number =
    cardPrefix != null && card.cardNumber != null
      ? `${cardPrefix}-${card.cardNumber}`
      : null;
  return { number, label: number };
}
