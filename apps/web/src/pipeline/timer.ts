import { tick } from "@factory/pipeline/tick";
import { db } from "../services";
import { workflowTasks } from "./starter";

/** One turn of the one-minute timer: starts the reconcile task when something is due. */
export const runTimer = (now: Date) => tick(workflowTasks, db().db, now);
