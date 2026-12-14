export const AccountingTopics = {
  JournalPosted: 'accounting.journal.posted.v1',
  JournalReversed: 'accounting.journal.reversed.v1',
} as const;

export interface JournalPostedV1 {
  journalId: string;
  bookId: string;
  number: string;
  date: string;
  total: string;
  journalType: string;
  sourceModule: string | null;
  sourceId: string | null;
}

export interface JournalReversedV1 {
  journalId: string;
  reversalJournalId: string;
}
