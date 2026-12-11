# Pi Web

Pi Web hosts coding-agent sessions for user-selected projects while keeping the web server's runtime concerns separate from project work.

## Language

**Host Runtime Environment**:
The environment owned by the Pi Web server and its framework runtime.
_Avoid_: Project environment, shell environment

**Project Command Environment**:
The environment presented to a command that Pi Web runs on behalf of a user-selected project.
_Avoid_: Host environment, inherited environment

**Built-in Project Shell**:
A shell entry point owned and operated by Pi Web for commands associated with a project.
_Avoid_: Extension shell, arbitrary child process

**Prompt Enhancement**:
The operation that hands the composer's current draft to a model for a one-shot rewrite, streamed back into the draft. It runs beside the session, never inside its timeline.
_Avoid_: Rewrite, polish

**Input Prediction**:
A background suggestion of the user's next sentences, shown as hold-to-send chips below the last reply after a turn ends. Distinct from the composer's file and command completion, which predicts tokens, not sentences.
_Avoid_: Autocomplete, completion
