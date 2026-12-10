# Convection · Meeting Rooms

Convection lets you discuss or advance work with several Agents in one meeting room. After you introduce a topic, participants speak in the configured order. Later speakers can build on the public discussion so far. Each room also has a meeting assistant you can talk to privately, without putting every thought into the public discussion.

## Create a Meeting Room

Prepare at least two Agents in the console, then click the plus button in the meeting list. The new room automatically selects a meeting assistant and participants. Open **Meeting overview** beside the room title to edit the topic, change the assistant, manage participants and track speaking turns.

Each room keeps its own public discussion, assistant chat, and workspace. Switching rooms does not mix those contents together.

## Public Discussion

Enter a topic in the composer and press Enter to hear from each member once in the room's default order. Use **Arrange discussion** to choose one speaker, one round, or two to five consecutive rounds. Moving an avatar changes the room's default speaking order. Starting the plan sends any text in the composer as an opening remark. An empty composer continues the existing discussion. Each participant reads earlier speakers' published replies. You can inspect a speaker's preparation and tool activity under their message.

<DocVideo src="/media/convection-discuss.mp4" caption="Start an ordered multi-agent round with Arrange discussion and follow sequential replies" />

Reasoning and execution details start in height-limited previews. The left arrow collapses or opens a section; the separate Full height / Limit height button changes its height. Thin lines separate reasoning, execution, and the final reply, which stays outside the process area. Reasoning in the private assistant chat uses the same preview and collapse controls.

Participants can use their configured tools and collaborate in the room's shared workspace. Files written by an earlier speaker can be read and continued by later members. Each Agent's long-term memory remains its own and is not shared automatically just because they attend the same meeting.

**Pause after this speaker** lets the current speaker finish. While paused, you can change meeting settings, consult the assistant, or choose **Resume** to continue the remaining turns. Sending another public message or starting a new plan while paused replaces those remaining turns. **Stop** ends the current plan immediately.

## Private Meeting Assistant

Click the meeting assistant tab on the right to open its private panel. The assistant answers using the public discussion and your existing private conversation. Private messages do not enter the public discussion, and other participants cannot see them. This chat gives text replies only and does not call tools.

<DocVideo src="/media/convection-assistant.mp4" caption="Open the right-hand meeting assistant panel to ask private follow-ups grounded in the discussion" />

The public discussion and private chat do not run at the same time. You can draft a message on one side while the other is responding, then send it after the current reply ends.

## Let an Agent Advance the Meeting

In Monsoon, you can ask an Agent to create a meeting room, choose its assistant and participants, arrange the speaking order, and start a discussion. It can also continue an existing meeting.

The Agent can read published public replies by round, wait for the round to finish, then ask follow-up questions or change participants for the next round.

For example:

> Ask the Architecture Researcher and Experience Reviewer to discuss this project's first-use flow, with the Content Editor as meeting assistant. Gather both participants' suggestions, discuss unresolved questions and give me a revision checklist.

Meetings started by an Agent appear in the Convection meeting list. Open the room to see participants' streaming replies or join the discussion yourself.

## Organize Discussion Context

In **Meeting commands**, **Compact meeting** archives and summarizes the public discussion. **Clear meeting** asks for confirmation, then archives and clears the public discussion. It preserves the room, roster and private assistant chat. The public composer also accepts `/compact` and `/reset`.

In the meeting assistant chat, `/compact` or `/reset` only updates that private conversation.
