import { createStoredChoice } from "./useStoredChoice";
import {
  parseWorkProcessLevel,
  WORK_PROCESS_LEVEL_DEFAULT,
  WORK_PROCESS_LEVEL_STORAGE_KEY,
  type WorkProcessLevel,
} from "@/lib/work-process-level";

const choice = createStoredChoice<WorkProcessLevel>(
  WORK_PROCESS_LEVEL_STORAGE_KEY,
  parseWorkProcessLevel,
  WORK_PROCESS_LEVEL_DEFAULT,
);

/** The work process level chosen in Settings on this browser; Standard until then. */
export function useWorkProcessLevel(): WorkProcessLevel {
  return choice.use();
}

export function setWorkProcessLevel(next: WorkProcessLevel): void {
  choice.set(next);
}
