<?php
// Deletes the attempts of the stand quiz, so each browser run starts a fresh attempt.
define('CLI_SCRIPT', true);
require(__DIR__ . '/config.php');
require_once($CFG->dirroot . '/mod/quiz/locallib.php');

$course = $DB->get_record('course', ['shortname' => 'FLOATAI'], '*', MUST_EXIST);
foreach ($DB->get_records('quiz', ['course' => $course->id]) as $quiz) {
    quiz_delete_all_attempts($quiz);
}
echo "ok\n";
