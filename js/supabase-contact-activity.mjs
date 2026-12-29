/**
 * Contact-list ordering by the most recent persisted interaction.
 *
 * The caller supplies last_interaction_at (including its chosen fallback).
 * Return a new array so rendering never mutates the source collection.
 */
export function sortContactsByActivity(contacts) {
  return [...contacts].sort((left, right) => {
    const leftTime = Date.parse(left?.last_interaction_at || "");
    const rightTime = Date.parse(right?.last_interaction_at || "");
    const leftValue = Number.isFinite(leftTime) ? leftTime : Number.NEGATIVE_INFINITY;
    const rightValue = Number.isFinite(rightTime) ? rightTime : Number.NEGATIVE_INFINITY;
    return rightValue - leftValue;
  });
}
