import { agentInstructions, completedText, sessionServiceKey } from "@pasa/core";
import { definePlugin, jobExecutorKey, type Job } from "@pasa/types";

export const localExecutorPlugin = definePlugin({
  manifest: {
    id: "executor-local",
    version: "0.1.0",
    apiVersion: "^1.0.0",
    requires: { services: { [sessionServiceKey]: "^1.1.0" } },
    provides: { [jobExecutorKey]: "1.0.0" },
  },
  setup(context) {
    const sessions = context.get(sessionServiceKey);
    function validateResume(job: Job) {
      if (job.sessionId && job.sessionScope !== sessions.resumeScope) {
        throw new Error("Resume this job with its original runtime and working directory");
      }
    }
    context.provide(jobExecutorKey, {
      id: "executor-local",
      validateResume,
      async execute(job, signal, bindSession) {
        validateResume(job);
        const scope = sessions.resumeScope;
        const prompt = job.sessionId && !job.continueFrom
          ? `继续之前中断的任务。先核对已完成的步骤，避免重复操作。原任务为\n${job.goal}`
          : job.goal;
        const events = await sessions.runTurn(prompt, signal, {
          instructions: agentInstructions("worker"),
          ...(job.sessionId && { resumeId: job.sessionId }),
          onOpen(id) {
            return bindSession(id, scope);
          },
        });
        return completedText(events);
      },
    });
  },
});
