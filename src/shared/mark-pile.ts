/**
 * Marks that no language needs on one letter: the seventh in a row, or the fifth without a width of its own, whatever stands between them. Such a
 * pile is painted over the lines around it. The source of a regular expression with the flag `u`.
 */
export const MARK_PILE = "(?<=\\p{M}{6})\\p{M}|(?<=(?:[\\p{Mn}\\p{Me}]\\p{Mc}*){4})[\\p{Mn}\\p{Me}]";
