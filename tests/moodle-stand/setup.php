<?php
// Creates the test data of the FloatAI stand: one course, one student, and a quiz with self-written questions.
// The quiz starts with two drag-and-drop pages, three classic questions, then two matching questions, a
// "Select missing words" question, and a random short-answer matching question. Pages 5 and 6 hold the same nine
// simple variants twice, once for selection mode and once for click mode: true/false, calculated multichoice with one
// and with several answers, calculated, simple calculated, a number with its unit typed in the box, unit radios, a unit
// list, and checkboxes with one correct answer. Page 7 is a description. Page 8 holds two "Select missing words"
// questions and a Cloze neighbour. Page 9 certifies Cloze mixed parts in both modes; pages 10 and 11 hold vertical and horizontal Ordering.
// Runs inside the stand container: php floatai_stand_setup.php <student password>. Prints JSON for the tests.
define('CLI_SCRIPT', true);
require(__DIR__ . '/config.php');
require_once($CFG->libdir . '/clilib.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
require_once($CFG->dirroot . '/mod/quiz/locallib.php');
require_once($CFG->dirroot . '/question/engine/bank.php');

use core_question\local\bank\question_version_status;

/** The number of quiz slots this version of the script creates. A stand with another number is built again. */
const FLOATAI_SLOTS = 46;

$password = $argv[1] ?? '';
if ($password === '') {
    cli_error('Pass the student password.');
}

\core\session\manager::set_user(get_admin());
// The stand loads nothing from other sites: MathJax would come from a CDN.
require_once($CFG->libdir . '/filterlib.php');
filter_set_global_state('mathjaxloader', TEXTFILTER_DISABLED);
$fixtureRevision = 'floatai-' . substr(hash_file('sha256', __FILE__), 0, 16);
$existing = $DB->get_record('course', ['shortname' => 'FLOATAI']);
if ($existing) {
    $quiz = $DB->get_record('quiz', ['course' => $existing->id]);
    if ($quiz && $existing->idnumber === $fixtureRevision && $DB->count_records('quiz_slots', ['quizid' => $quiz->id]) === FLOATAI_SLOTS) {
        $cm = get_coursemodule_from_instance('quiz', $quiz->id, $existing->id, false, MUST_EXIST);
        echo json_encode(['courseid' => (int) $existing->id, 'cmid' => (int) $cm->id]), "\n";
        exit(0);
    }
    // A run that stopped half way, or a stand from an older version of this script: start again.
    delete_course($existing, false);
}

$generator = new testing_data_generator();
$course = $generator->create_course(['fullname' => 'FloatAI stand course', 'shortname' => 'FLOATAI', 'idnumber' => $fixtureRevision]);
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

// A "Select missing words" question with one blank, next to the matching questions.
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

// ——— Simple types for pages 5 (selection mode) and 6 (click mode) ———

$truefalse = fn (string $name, string $text, bool $true) => floatai_save('truefalse', $category, $name, $text, [
    'correctanswer' => $true ? 1 : 0,
    'feedbacktrue' => ['text' => '', 'format' => FORMAT_HTML],
    'feedbackfalse' => ['text' => '', 'format' => FORMAT_HTML],
    'showstandardinstruction' => 0,
    'penalty' => 1,
]);
$truefalsea = $truefalse('Freezing point', '<p>Water freezes at 0 degrees Celsius at sea level.</p>', true);
$truefalseb = $truefalse('Moon size', '<p>The Moon is larger than the Earth.</p>', false);

/**
 * Adds the values of the variables of a calculated question. Moodle shows one item per attempt: the `n`-th value of
 * every variable. The editing wizard saves the same records on its last page.
 */
function floatai_dataset_items(stdClass $question, array $values): void {
    global $DB;
    $definitions = $DB->get_records_sql('SELECT d.* FROM {question_dataset_definitions} d
        JOIN {question_datasets} q ON q.datasetdefinition = d.id WHERE q.question = ?', [$question->id]);
    if (count($definitions) !== count($values)) {
        cli_error("The question {$question->name} has other variables than " . implode(', ', array_keys($values)));
    }
    foreach ($definitions as $definition) {
        foreach ($values[$definition->name] as $index => $value) {
            $DB->insert_record('question_dataset_items',
                ['definition' => $definition->id, 'itemnumber' => $index + 1, 'value' => $value]);
        }
        $definition->itemcount = count($values[$definition->name]);
        $DB->update_record('question_dataset_definitions', $definition);
    }
}

/**
 * Unit options of a numerical or calculated question. `$display`: none, input (typed in the box), radio or select.
 * The first unit has the multiplier 1: the answers are in that unit.
 */
function floatai_units(string $display, array $units = [], bool $before = false): array {
    $role = $display === 'none' ? 3 : 1;
    return [
        'unitrole' => $role,
        'unitpenalty' => 0.1,
        'unitgradingtypes' => 1,
        'unitsleft' => $before ? 1 : 0,
        'multichoicedisplay' => ['none' => 0, 'input' => 0, 'radio' => 1, 'select' => 2][$display],
        'unit' => array_keys($units),
        'multiplier' => array_values($units),
    ];
}

$none = [['text' => '', 'format' => FORMAT_HTML]];
$numerical = fn (string $name, string $text, string $answer, array $units) => floatai_save('numerical', $category, $name, $text, [
    'answer' => [$answer],
    'fraction' => ['1.0'],
    'tolerance' => [0],
    'feedback' => $none,
] + $units);

/** A calculated or simple calculated question with one formula and the given values of its variables. */
$calculated = function (string $qtype, string $name, string $text, string $formula, array $values, array $units) use ($category, $none) {
    $question = floatai_save($qtype, $category, $name, $text, [
        'answer' => [$formula],
        'fraction' => ['1.0'],
        'tolerance' => [0.01],
        'tolerancetype' => [1],
        'correctanswerlength' => [0],
        'correctanswerformat' => [1],
        'feedback' => $none,
        'synchronize' => 0,
        'answernumbering' => 'abc',
        'shuffleanswers' => 0,
        // Simple calculated reads its variables from the form, calculated finds them in the formula.
        'datasetdef' => array_map(fn ($name) => "1-0-{$name}", array_keys($values)),
        'definition' => [],
        'number' => [],
        'itemid' => [],
    ] + $units);
    floatai_dataset_items($question, $values);
    return $question;
};

/** Calculated multichoice: each choice is a formula that Moodle evaluates with the values of the attempt. */
$calculatedmulti = function (string $name, string $text, array $choices, bool $single, array $values) use ($category, $feedback) {
    $question = floatai_save('calculatedmulti', $category, $name, $text, $feedback + [
        'single' => $single ? 1 : 0,
        'answernumbering' => 'abc',
        'shuffleanswers' => 0,
        'synchronize' => 0,
        'answer' => array_map(fn ($formula) => ['text' => $formula, 'format' => FORMAT_PLAIN], array_keys($choices)),
        'fraction' => array_values($choices),
        'tolerance' => array_fill(0, count($choices), 0.01),
        'tolerancetype' => array_fill(0, count($choices), 1),
        'correctanswerlength' => array_fill(0, count($choices), 0),
        'correctanswerformat' => array_fill(0, count($choices), 1),
        'feedback' => array_fill(0, count($choices), ['text' => '', 'format' => FORMAT_HTML]),
    ] + floatai_units('none'));
    floatai_dataset_items($question, $values);
    return $question;
};

$marblesa = $calculatedmulti('Marbles', '<p>A bag holds {r} red marbles and {g} green marbles. How many marbles are in the bag?</p>',
    ['{={r} + {g}}' => '1.0', '{={r} * {g}}' => '0.0', '{={r} - {g}}' => '0.0'], true,
    ['r' => [7, 8, 9, 6, 5], 'g' => [3, 4, 2, 5, 4]]);
$multiplesa = $calculatedmulti('Multiples', '<p>Which of these numbers are multiples of {k}? Select all that apply.</p>',
    ['{={k} * 2}' => '0.5', '{={k} * 3 + 1}' => '-0.5', '{={k} * 3}' => '0.5', '{={k} * 2 + 1}' => '-0.5'], false,
    ['k' => [3, 4, 5, 6, 7]]);
$seatsb = $calculatedmulti('Train seats', '<p>A train has {c} carriages with {s} seats each. How many seats does the train have?</p>',
    ['{={c} + {s}}' => '0.0', '{={c} * {s}}' => '1.0', '{={c} * {s} + {c}}' => '0.0'], true,
    ['c' => [4, 5, 6, 7, 8], 's' => [20, 24, 30, 16, 12]]);
$greaterb = $calculatedmulti('Greater than', '<p>Which of these numbers are greater than {m}? Select all that apply.</p>',
    ['{={m} - 3}' => '-0.5', '{={m} + 5}' => '0.5', '{={m} - 9}' => '-0.5', '{={m} + 12}' => '0.5'], false,
    ['m' => [20, 30, 40, 50, 60]]);

$areaa = $calculated('calculated', 'Rectangle area',
    '<p>A rectangle is {w} cm long and {h} cm wide. What is its area in square centimetres? Give only the number.</p>',
    '{w} * {h}', ['w' => [3, 4, 5, 6, 7], 'h' => [2, 3, 4, 5, 6]], floatai_units('none'));
$tanka = $calculated('calculatedsimple', 'Water tank',
    '<p>A tank holds {a} litres of water. Then {b} more litres are poured in. How much water is in the tank now?</p>',
    '{a} + {b}', ['a' => [40, 55, 60, 75, 80], 'b' => [15, 20, 25, 30, 35]], floatai_units('radio', ['L' => '1.0', 'mL' => '1000']));
$rideb = $calculated('calculated', 'Bike ride',
    '<p>A cyclist rides at {v} km/h for {t} hours. How far does the cyclist ride?</p>',
    '{v} * {t}', ['v' => [12, 15, 18, 20, 24], 't' => [2, 3, 2, 4, 3]], floatai_units('select', ['km' => '1.0', 'm' => '1000']));
$productb = $calculated('calculatedsimple', 'Product',
    '<p>What is {x} multiplied by {y}? Give only the number.</p>',
    '{x} * {y}', ['x' => [6, 7, 8, 9, 12], 'y' => [3, 4, 6, 7, 8]], floatai_units('none'));

$pencila = $numerical('Pencil', '<p>A pencil is 15 centimetres long. How long is it in millimetres? Write the number and the unit, for example 20 mm.</p>',
    '150', floatai_units('input', ['mm' => '1.0', 'cm' => '0.1']));
$tracka = $numerical('Running track', '<p>A running track is 2.5 kilometres long. How long is the track?</p>',
    '2.5', floatai_units('radio', ['km' => '1.0', 'm' => '1000', 'cm' => '100000']));
$ticketsa = $numerical('Museum tickets', '<p>Three museum tickets cost 12 euros each. What is the total price in euros?</p>',
    '36', floatai_units('select', ['€' => '1.0', '$' => '1.1'], true));
$notebookb = $numerical('Notebook and pen', '<p>A notebook costs 3 dollars and a pen costs 2 dollars. How much do they cost together? Write the amount with the dollar sign before the number, for example $ 7.</p>',
    '5', floatai_units('input', ['$' => '1.0'], true));
$bookb = $numerical('Book and bag', '<p>A book costs 8 pounds and a bag costs 15 pounds. How much do they cost together?</p>',
    '23', floatai_units('radio', ['£' => '1.0', '€' => '1.15'], true));
$carb = $numerical('Car trip', '<p>A car travels at 60 kilometres per hour for 2 hours. How far does it travel?</p>',
    '120', floatai_units('select', ['km' => '1.0', 'm' => '1000', 'mi' => '0.621371']));

// Checkboxes, but only one answer is right.
$mammala = $multichoice('Mammal', 'Which of these animals is a mammal? Select all that apply.',
    ['Shark', 'Dolphin', 'Eagle', 'Frog'], ['-0.5', '1.0', '-0.5', '-0.5'], false);
$evenb = $multichoice('Even number', 'Which of these numbers are even? Select all that apply.',
    ['3', '7', '8', '11'], ['-0.5', '-0.5', '1.0', '-0.5'], false);

$description = floatai_save('description', $category, 'End', '<p>This is the end of the FloatAI stand quiz. There is nothing to answer here.</p>', [
    'defaultmark' => 0,
]);

// ——— Page 8: "Select missing words" and a Cloze question that looks similar ———

// Five blanks in two paragraphs and a table, three groups shuffled in each attempt, a distractor in every group, and
// "0" as a choice of two groups. [[N]] names the right choice N of the blank.
$science = floatai_save('gapselect', $category, 'Science passage',
    '<p>At sea level, water boils at [[1]] degrees Celsius and freezes at [[2]] degrees Celsius.</p>' .
    '<table><tbody><tr><th>Planet</th><th>Moons</th></tr><tr><td>Mars</td><td>[[3]]</td></tr>' .
    '<tr><td>Earth</td><td>[[4]]</td></tr></tbody></table>' .
    '<p>The planet known as the Red Planet is [[5]].</p>', $feedback + [
    'shuffleanswers' => 1,
    'choices' => [
        ['answer' => '100', 'choicegroup' => 1],
        ['answer' => '0', 'choicegroup' => 1],
        ['answer' => '2', 'choicegroup' => 2],
        ['answer' => '1', 'choicegroup' => 2],
        ['answer' => 'Mars', 'choicegroup' => 3],
        ['answer' => '50', 'choicegroup' => 1],
        ['answer' => '0', 'choicegroup' => 2],
        ['answer' => 'Venus', 'choicegroup' => 3],
    ],
]);

// Three blanks in a paragraph and a list, two groups, shuffled, with a distractor in each group.
$travel = floatai_save('gapselect', $category, 'Travel passage',
    '<p>The capital of Italy is [[1]], and the capital of Spain is [[2]].</p>' .
    '<ul><li>The largest ocean on Earth is the [[3]] Ocean.</li></ul>', $feedback + [
    'shuffleanswers' => 1,
    'choices' => [
        ['answer' => 'Rome', 'choicegroup' => 1],
        ['answer' => 'Madrid', 'choicegroup' => 1],
        ['answer' => 'Pacific', 'choicegroup' => 2],
        ['answer' => 'Lisbon', 'choicegroup' => 1],
        ['answer' => 'Atlantic', 'choicegroup' => 2],
    ],
]);

// Embedded answers with a drop-down list and a number box: a composite type for a later phase.
$cloze = floatai_save('multianswer', $category, 'Cloze',
    '<p>The capital of France is {1:MULTICHOICE:=Paris~Rome~Berlin}, and two plus two is {1:NUMERICAL:=4}.</p>', []);

$clozetext = '<p>Complete all parts. The capital of France is {1:SHORTANSWER:=Paris}. ' .
    'Solve 3x + 5 = 20: x = {1:NUMERICAL:=5:0}. The Red Planet is {1:MULTICHOICE:Venus~=Mars~Jupiter}.</p>' .
    '<p>Two is even: {1:MULTICHOICE_V:False~=True}</p>' .
    '<p>Three is even: {1:MULTICHOICE_H:=False~True}</p>' .
    '<p>Select primes: {1:MULTIRESPONSE:%50%2~%-100%4~%50%5~%-100%9}</p>' .
    '<p>Select squares: {1:MULTIRESPONSE_H:%50%4~%-100%5~%50%9~%-100%2}</p>';
$clozeselection = floatai_save('multianswer', $category, 'Cloze selection', $clozetext, []);
$clozeclick = floatai_save('multianswer', $category, 'Cloze click', $clozetext, []);

question_bank::get_qtype('ordering');
question_bank::load_question_definition_classes('ordering');
$makeorder = fn(string $name, array $items, int $layout) => floatai_save('ordering', $category, $name,
    '<p>Put these numbers in ascending order, from smallest to largest.</p>', $feedback + [
        'layouttype' => $layout, 'selecttype' => qtype_ordering_question::SELECT_ALL,
        'selectcount' => 4, 'gradingtype' => qtype_ordering_question::GRADING_RELATIVE_ALL_PREVIOUS_AND_NEXT,
        'showgrading' => 1, 'numberingstyle' => qtype_ordering_question::NUMBERING_STYLE_DEFAULT,
        'countanswers' => count($items), 'answer' => array_map(fn($text) => ['text' => $text, 'format' => FORMAT_HTML], $items),
    ]);
$ordervertical = $makeorder('Ordering vertical', ['1', '2', '3', '4'], qtype_ordering_question::LAYOUT_VERTICAL);
$orderhorizontal = $makeorder('Ordering horizontal', ['10', '20', '30', '40'], qtype_ordering_question::LAYOUT_HORIZONTAL);

/** Original diagram for visual questions, stored only in the dummy stand's draft area. */
function floatai_shape_draft(): int {
    global $USER;
    $image = imagecreatetruecolor(400, 200);
    imagefill($image, 0, 0, imagecolorallocate($image, 255, 255, 255));
    imagefilledellipse($image, 100, 110, 80, 80, imagecolorallocate($image, 30, 100, 220));
    imagefilledrectangle($image, 260, 70, 340, 150, imagecolorallocate($image, 220, 40, 40));
    ob_start(); imagepng($image); $png = ob_get_clean(); imagedestroy($image);
    $draft = 0; file_prepare_draft_area($draft, null, null, null, null);
    get_file_storage()->create_file_from_string((object)[
        'contextid' => context_user::instance($USER->id)->id, 'component' => 'user', 'filearea' => 'draft',
        'itemid' => $draft, 'filepath' => '/', 'filename' => 'floatai-shapes.png',
    ], $png);
    return $draft;
}
$makeimage = fn(string $name, bool $reuse = false) => floatai_save('ddimageortext', $category, $name,
    $reuse ? '<p>Put the reusable Shape label above both shapes in the image.</p>'
        : '<p>Place Circle above the circle and Square above the square in the image.</p>', $feedback + [
        'bgimage' => floatai_shape_draft(), 'shuffleanswers' => 0,
        'drags' => $reuse ? [['dragitemtype' => 'word', 'draggroup' => '1', 'infinite' => '1'], ['dragitemtype' => 'word', 'draggroup' => '2', 'infinite' => '0']]
            : array_fill(0, 3, ['dragitemtype' => 'word', 'draggroup' => '1', 'infinite' => '0']),
        'dragitem' => $reuse ? [0, 0] : [0, 0, 0], 'draglabel' => $reuse ? ['Shape', 'Other'] : ['Circle', 'Square', 'Triangle'],
        'drops' => [['xleft' => '60', 'ytop' => '20', 'choice' => '1', 'droplabel' => ''],
                    ['xleft' => '260', 'ytop' => '20', 'choice' => $reuse ? '1' : '2', 'droplabel' => '']],
    ]);
$imageselection = $makeimage('Image labels selection');
$imageclick = $makeimage('Image labels click', true);

$makemarkers = fn(string $name, bool $reuse = false) => floatai_save('ddmarker', $category, $name,
    $reuse ? '<p>Place the Centre marker at the centre of both shapes.</p>'
        : '<p>Place Circle centre at the centre of the circle and Square centre at the centre of the square.</p>', $feedback + [
        'bgimage' => floatai_shape_draft(), 'shuffleanswers' => 0, 'showmisplaced' => 0,
        'drags' => $reuse ? [['label' => 'Centre', 'noofdrags' => 2]]
            : [['label' => 'Circle centre', 'noofdrags' => 1], ['label' => 'Square centre', 'noofdrags' => 1]],
        'drops' => [['shape' => 'circle', 'coords' => '100,110;20', 'choice' => 1],
                    ['shape' => 'circle', 'coords' => '300,110;20', 'choice' => $reuse ? 1 : 2]],
    ]);
$markerselection = $makemarkers('Markers selection');
$markerclick = $makemarkers('Markers click', true);

$makeessay = fn(string $name, string $format, string $template = '') => floatai_save('essay', $category, $name,
    '<p>Write 5-12 words about clear explanations.</p>', [
        'responseformat' => $format, 'responserequired' => 1, 'responsefieldlines' => 5,
        'minwordlimit' => 5, 'maxwordlimit' => 12, 'attachments' => $format === 'noinline' ? 1 : 0,
        'attachmentsrequired' => $format === 'noinline' ? 1 : 0, 'maxbytes' => 0, 'filetypeslist' => '',
        'graderinfo' => ['text' => 'PRIVATE GRADER INFORMATION', 'format' => FORMAT_HTML],
        'responsetemplate' => ['text' => $template, 'format' => FORMAT_HTML],
    ]);
$essayplain = $makeessay('Essay plain', 'plain');
$essaymono = $makeessay('Essay monospaced', 'monospaced');
$essayrichselection = $makeessay('Essay Tiny selection', 'editor');
$essayrichclick = $makeessay('Essay Tiny click', 'editor');
$essaytemplate = $makeessay('Essay template', 'plain', 'Keep this starter.');
$essayfile = $makeessay('Essay attachments only', 'noinline');

// Keep this extra short-answer outside randomsamatch's fixed three-question pool.
$mathcategory = $generator->get_plugin_generator('core_question')->create_question_category([
    'contextid' => $category->contextid, 'name' => 'FloatAI native math',
]);
$mathnative = floatai_save('shortanswer', $mathcategory, 'Native MathML fraction',
    '<p>Solve for x: <math xmlns="http://www.w3.org/1998/Math/MathML"><mrow><mfrac><mrow><mn>3</mn><mi>x</mi><mo>+</mo><mn>5</mn></mrow><mn>2</mn></mfrac><mo>=</mo><mn>10</mn></mrow></math>. Write one number.</p>', [
        'usecase' => 0, 'answer' => ['5'], 'fraction' => ['1.0'],
        'feedback' => [['text' => '', 'format' => FORMAT_HTML]],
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
foreach ([
    5 => [$truefalsea, $marblesa, $multiplesa, $areaa, $tanka, $pencila, $tracka, $ticketsa, $mammala],
    6 => [$truefalseb, $seatsb, $greaterb, $rideb, $productb, $notebookb, $bookb, $carb, $evenb],
    7 => [$description],
    8 => [$science, $travel, $cloze],
    9 => [$clozeselection, $clozeclick],
    10 => [$ordervertical],
    11 => [$orderhorizontal],
    12 => [$imageselection],
    13 => [$imageclick],
    14 => [$markerselection],
    15 => [$markerclick],
    16 => [$essayplain],
    17 => [$essaymono],
    18 => [$essayrichselection],
    19 => [$essayrichclick],
    20 => [$essaytemplate, $essayfile],
    21 => [$mathnative],
] as $number => $questions) {
    foreach ($questions as $question) {
        quiz_add_quiz_question($question->id, $quiz, $number);
    }
}
if ($DB->count_records('quiz_slots', ['quizid' => $quiz->id]) !== FLOATAI_SLOTS) {
    cli_error('The quiz does not have ' . FLOATAI_SLOTS . ' slots.');
}
\mod_quiz\quiz_settings::create($quiz->id)->get_grade_calculator()->recompute_quiz_sumgrades();

echo json_encode(['courseid' => (int) $course->id, 'cmid' => (int) $quiz->cmid]), "\n";
