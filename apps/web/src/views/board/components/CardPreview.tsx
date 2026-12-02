import type { BoardCard } from "../types";
import { formatCardTicket } from "~/utils/card-ticket";
import Card from "./Card";

interface CardPreviewProps {
  card: BoardCard;
  cardPrefix: string;
}

export default function CardPreview({ card, cardPrefix }: CardPreviewProps) {
  return (
    <Card
      title={card.title}
      ticketNumber={formatCardTicket(card, cardPrefix).label}
      labels={card.labels}
      members={card.members}
      checklists={card.checklists}
      description={card.description ?? null}
      comments={card.comments}
      attachments={card.attachments}
      dueDate={card.dueDate ?? null}
    />
  );
}
