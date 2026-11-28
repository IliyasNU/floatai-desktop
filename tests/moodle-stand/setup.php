<?php
// Creates the test data of the FloatAI stand: one course, one student, and a quiz with self-written questions.
// The quiz has four pages: two drag-and-drop questions, three classic questions, then two matching questions, a
// "Select missing words" question, and a random short-answer matching question.
// Runs inside the stand container: php floatai_stand_setup.php <student password>. Prints JSON for the tests.
define('CLI_SCRIPT', true);
require(__DIR__ . '/config.php');
require_once($CFG->libdir . '/clilib.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
require_once($CFG->dirroot . '/mod/quiz/locallib.php');
require_once($CFG->dirroot . '/question/engine/bank.php');

use core_question\local\bank\question_version_status;

$password = $argv[1] ?? '';
if ($password === '') {
    cli_error('Pass the student password.');
}

\core\session\manager::set_user(get_admin());
// The stand loads nothing from other sites: MathJax would come from a CDN.
require_once($CFG->libdir . '/filterlib.php');
filter_set_global_state('mathjaxloader', TEXTFILTER_DISABLED);
$existing = $DB->get_record('course', ['shortname' => 'FLOATAI']);
if ($existing) {
    $quiz = $DB->get_record('quiz', ['course' => $existing->id]);
    if ($quiz && $DB->count_records('quiz_slots', ['quizid' => $quiz->id]) === 9) {
        $cm = get_coursemodule_from_instance('quiz', $quiz->id, $existing->id, false, MUST_EXIST);
        echo json_encode(['courseid' => (int) $existing->id, 'cmid' => (int) $cm->id]), "\n";
        exit(0);
    }
    // A run that stopped half way, or a stand from an older version of this script: start again.
    delete_course($existing, false);
}

$generator = new testing_data_generator();
$course = $generator->create_course(['fullname' => 'FloatAI stand course', 'shortname' => 'FLOATAI']);
$student = $DB->get_record('user', ['username' => 'floatai-student']);
if ($student) {
    update_internal_user_password($student, $password);
} else {
    $student = $generator->create_user([
        'username' => 'floatai-student',
        'password' => $password,
        'firstname' => 'Stand',
        'lastname' => 'Student',
        'email' => 'student@example.invalid',
    ]);
}
$generator->enrol_user($student->id, $course->id, 'student');
$category = question_make_default_categories([context_course::instance($course->id)]);

/** Saves a question the way the question editing form does. */
function floatai_save(string $qtype, stdClass $category, string $name, string $text, array $fields): stdClass {
    $form = (object) array_merge([
        'category' => $category->id . ',' . $category->contextid,
        'name' => $name,
        'questiontext' => ['text' => $text, 'format' => FORMAT_HTML],
        'generalfeedback' => ['text' => '', 'format' => FORMAT_HTML],
        'defaultmark' => 1,
        'penalty' => 0.3333333,
        'status' => question_version_status::QUESTION_STATUS_READY,
    ], $fields);
    $question = (object) ['qtype' => $qtype, 'category' => $category->id, 'contextid' => $category->contextid];
    return question_bank::get_qtype($qtype)->save_question($question, $form);
}

$feedback = [
    'correctfeedback' => ['text' => '', 'format' => FORMAT_HTML],
    'partiallycorrectfeedback' => ['text' => '', 'format' => FORMAT_HTML],
    'incorrectfeedback' => ['text' => '', 'format' => FORMAT_HTML],
    'shownumcorrect' => 0,
];

// A reference in two rows, like a citation exercise. Six blanks, six text items, one group.
$reference = floatai_save('ddwtos', $category, 'Reference',
    '<p>Build a correct reference by dragging and dropping the given elements.</p>' .
    '<p>[[1]] ([[2]]). [[3]].</p><p>[[4]], [[5]]. [[6]]</p>', $feedback + [
    'shuffleanswers' => 0,
    'choices' => [
        ['answer' => 'Rivera, A., &amp; Chen, M.', 'choicegroup' => 1],
        ['answer' => '2021', 'choicegroup' => 1],
        ['answer' => 'Reading habits of first-year students', 'choicegroup' => 1],
        ['answer' => 'Journal of Campus Studies', 'choicegroup' => 1],
        ['answer' => '14(2), 101–118', 'choicegroup' => 1],
        ['answer' => 'https://doi.org/10.5555/stand.2021.014', 'choicegroup' => 1],
    ],
]);

// Two groups, two items with the same label, and an item that can go into several places.
$groups = floatai_save('ddwtos', $category, 'Groups',
    '<p>Complete the sentence: [[1]] and [[4]] are [[2]], and [[5]] is a [[3]].</p>', $feedback + [
    'shuffleanswers' => 0,
    'choices' => [
        ['answer' => 'Red', 'choicegroup' => 1],
        ['answer' => 'colours', 'choicegroup' => 2],
        ['answer' => 'shape', 'choicegroup' => 2, 'infinite' => 1],
        ['answer' => 'Blue', 'choicegroup' => 1],
        ['answer' => 'Square', 'choicegroup' => 1],
        ['answer' => 'Red', 'choicegroup' => 1],
    ],
]);

$multichoice = fn (string $name, string $text, array $answers, array $fractions, bool $single) =>
    floatai_save('multichoice', $category, $name, $text, $feedback + [
        'single' => $single ? 1 : 0,
        'shuffleanswers' => 0,
        'answernumbering' => 'abc',
        'showstandardinstruction' => 0,
        'answer' => array_map(fn ($a) => ['text' => $a, 'format' => FORMAT_PLAIN], $answers),
        'fraction' => $fractions,
        'feedback' => array_map(fn () => ['text' => '', 'format' => FORMAT_HTML], $answers),
    ]);
$single = $multichoice('Planet', 'Which planet is known as the Red Planet?', ['Mars', 'Venus', 'Jupiter'], ['1.0', '0.0', '0.0'], true);
$multiple = $multichoice('Primes', 'Which of these numbers are prime? Select all that apply.', ['2', '4', '5', '9'], ['0.5', '-0.5', '0.5', '-0.5'], false);
$short = floatai_save('shortanswer', $category, 'Capital', 'What is the capital of France? Write one word.', [
    'usecase' => 0,
    'answer' => ['Paris'],
    'fraction' => ['1.0'],
    'feedback' => [['text' => '', 'format' => FORMAT_HTML]],
]);

// Matching with a drop-down list in each row: five incidents, two categories that repeat, shuffled for each attempt.
$incidents = floatai_save('match', $category, 'Safety or security',
    '<p>Decide whether each incident is a safety issue or a security issue.</p>', $feedback + [
    'shuffleanswers' => 1,
    'subquestions' => array_map(fn ($text) => ['text' => "<p>{$text}</p>", 'format' => FORMAT_HTML], [
        'A forklift tips over in the warehouse.',
        'A phishing email collects staff passwords.',
        'A wet floor makes a visitor slip in the lobby.',
        'Someone copies exam files from an unlocked laptop.',
        'An overheated battery starts a small fire in the lab.',
    ]),
    'subanswers' => ['Safety', 'Security', 'Safety', 'Security', 'Safety'],
    'noanswers' => 5,
]);

// A second matching question on the same page, with a choice that matches no row.
$capitals = floatai_save('match', $category, 'Capitals',
    '<p>Match each country with its capital.</p>', $feedback + [
    'shuffleanswers' => 1,
    'subquestions' => array_map(fn ($text) => ['text' => $text, 'format' => FORMAT_HTML], ['France', 'Italy', 'Japan', '']),
    'subanswers' => ['Paris', 'Rome', 'Tokyo', 'Berlin'],
    'noanswers' => 4,
]);

// Drop-down lists inside the text: another question type that FloatAI does not fill.
$gaps = floatai_save('gapselect', $category, 'Boiling point',
    '<p>At sea level, water boils at [[1]] degrees Celsius.</p>', $feedback + [
    'shuffleanswers' => 0,
    'choices' => [['answer' => '100', 'choicegroup' => 1], ['answer' => '50', 'choicegroup' => 1]],
]);

// Random short-answer matching takes its rows from the short-answer questions of the category: the capital question
// of the quiz and two that are only in the question bank.
$shortanswer = fn (string $name, string $text, string $answer) => floatai_save('shortanswer', $category, $name, $text, [
    'usecase' => 0,
    'answer' => [$answer],
    'fraction' => ['1.0'],
    'feedback' => [['text' => '', 'format' => FORMAT_HTML]],
]);
$shortanswer('Largest planet', 'Which planet is the largest in the solar system?', 'Jupiter');
$shortanswer('Gold', 'What is the chemical symbol for gold?', 'Au');
$randommatch = floatai_save('randomsamatch', $category, 'Random matching',
    '<p>Match each question with its short answer.</p>', $feedback + [
    'choose' => 3,
    'subcats' => 0,
]);

$quiz = $generator->create_module('quiz', [
    'course' => $course->id,
    'name' => 'FloatAI stand quiz',
    'questionsperpage' => 1,
    'navmethod' => 'free',
    'preferredbehaviour' => 'deferredfeedback',
    'attempts' => 0,
]);
quiz_add_quiz_question($reference->id, $quiz, 1);
quiz_add_quiz_question($groups->id, $quiz, 2);
quiz_add_quiz_question($single->id, $quiz, 3);
quiz_add_quiz_question($multiple->id, $quiz, 3);
quiz_add_quiz_question($short->id, $quiz, 3);
quiz_add_quiz_question($incidents->id, $quiz, 4);
quiz_add_quiz_question($capitals->id, $quiz, 4);
quiz_add_quiz_question($gaps->id, $quiz, 4);
quiz_add_quiz_question($randommatch->id, $quiz, 4);
\mod_quiz\quiz_settings::create($quiz->id)->get_grade_calculator()->recompute_quiz_sumgrades();

echo json_encode(['courseid' => (int) $course->id, 'cmid' => (int) $quiz->cmid]), "\n";
