-- Answers people gave in the dashboard to questions asked by agents (#49). question_id is the id of the event question.asked.
CREATE TABLE question_answers (
  question_id  TEXT PRIMARY KEY,
  answer       TEXT NOT NULL,
  person       TEXT NOT NULL,
  at           TEXT NOT NULL
);
