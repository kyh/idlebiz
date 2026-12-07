import { oc, type } from "@orpc/contract";
import { z } from "zod";
import { LibraryNoteSchema, LibraryPathSchema } from "@repo/domain/library";
import type { LibraryFile, LibraryView } from "@repo/domain/library";

export const libraryContract = {
  addNote: oc.input(LibraryNoteSchema).output(type<{ path: string }>()),
  read: oc.input(z.object({ path: LibraryPathSchema })).output(type<LibraryFile | null>()),
  view: oc.output(type<LibraryView>()),
};
