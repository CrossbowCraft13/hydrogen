import type { Task } from './types';

/** What the settings call the tasks. */
export const TASKS: { task: Task; title: string; note: string }[] = [
  { task: 'lead', title: 'Directing', note: 'Writes the script, hands out the work, and edits the video.' },
  { task: 'build', title: 'Scenes', note: 'Builds the models, scenes, sound and thumbnail.' },
  { task: 'words', title: 'Hermes', note: 'Ideas, titles, descriptions, and learning from the results.' },
  { task: 'quick', title: 'Small tasks', note: 'Recording the voice and judging comments.' },
  { task: 'look', title: 'Looking at frames', note: 'Tells Hermes what the finished video shows. Needs a model that sees.' },
];
