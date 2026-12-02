import { expect, it, vi } from "vitest";

import { formatCardTicket } from "./card-ticket";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: number[]) =>
    strings.reduce((text, part, i) => text + part + (values[i] ?? ""), ""),
}));

it("formats GitHub tickets for cards, copying and search, and preserves local tickets", () => {
  const githubCard = {
    cardNumber: 127,
    githubRepository: "clockworkdigital/kan",
    githubIssueNumber: 49,
    githubPrNumber: 58,
  };

  expect(formatCardTicket(githubCard, "TAI")).toEqual({
    number: "#49",
    label: "#49 · PR #58",
  });
  expect(
    formatCardTicket({ ...githubCard, githubPrNumber: null }, "TAI").label,
  ).toBe("#49");
  expect(formatCardTicket(githubCard, "TAI", true).label).toBe("kan#49");

  const localCard = {
    cardNumber: 127,
    githubRepository: null,
    githubIssueNumber: null,
  };
  expect(formatCardTicket(localCard, "TAI")).toEqual({
    number: "TAI-127",
    label: "TAI-127",
  });
  expect(
    formatCardTicket({ ...localCard, cardNumber: null }, "TAI").label,
  ).toBeNull();
});
