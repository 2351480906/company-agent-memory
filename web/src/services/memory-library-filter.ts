import type { MemoryRecordView } from './memory-client.js';
import type { LifecycleStatus, VerificationStatus } from './taxonomy.js';

export function filterMemoryLibraryRecords(
  records: readonly MemoryRecordView[],
  input: { query: string; verificationStatus: VerificationStatus | 'all'; lifecycleStatus: LifecycleStatus | 'all' },
): MemoryRecordView[] {
  const query = input.query.trim().normalize('NFKC').toLocaleLowerCase();
  return records.filter(({ current }) => {
    if (input.lifecycleStatus !== 'all' && current.lifecycle_status !== input.lifecycleStatus) return false;
    if (input.verificationStatus !== 'all' && current.verification_status !== input.verificationStatus) return false;
    return !query || `${current.title}\n${current.body}`.normalize('NFKC').toLocaleLowerCase().includes(query);
  });
}
