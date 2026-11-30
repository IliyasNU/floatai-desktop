<?php
// Test-only media and formula quiz in its own course; run inside the isolated Moodle container.
// It deletes and recreates only the course with the short name FLOATAI-DESKTOP-MEDIA. All pictures are generated here.
// MathJax is switched on only in that course's context: other courses keep their filter settings.
define('CLI_SCRIPT', true);
require(__DIR__ . '/config.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
require_once($CFG->libdir . '/filterlib.php');
require_once($CFG->dirroot . '/mod/quiz/locallib.php');
require_once($CFG->dirroot . '/question/engine/bank.php');
\core\session\manager::set_user(get_admin());
$old = $DB->get_record('course', ['shortname' => 'FLOATAI-DESKTOP-MEDIA']);
if ($old) delete_course($old, false);
$gen = new testing_data_generator();
$course = $gen->create_course(['fullname' => 'FloatAI desktop media test', 'shortname' => 'FLOATAI-DESKTOP-MEDIA']);
$student = $DB->get_record('user', ['username' => 'floatai-student'], '*', MUST_EXIST);
$gen->enrol_user($student->id, $course->id, 'student');
$context = context_course::instance($course->id);
// The shared stand setup disables MathJax site-wide. "Off, but available" keeps it off elsewhere and lets this course enable it.
$states = filter_get_global_states();
if (!isset($states['mathjaxloader']) || (int)$states['mathjaxloader']->active === TEXTFILTER_DISABLED) filter_set_global_state('mathjaxloader', TEXTFILTER_OFF);
filter_set_local_state('mathjaxloader', $context->id, TEXTFILTER_ON);
$cat = $gen->get_plugin_generator('core_question')->create_question_category(['contextid' => $context->id]);
function desktop_question($type, $cat, $name, $text, $extra) {
    $form = (object)array_merge(['category' => $cat->id . ',' . $cat->contextid, 'name' => $name,
        'questiontext' => ['text' => $text, 'format' => FORMAT_HTML], 'generalfeedback' => ['text' => '', 'format' => FORMAT_HTML],
        'defaultmark' => 1, 'penalty' => 0, 'status' => \core_question\local\bank\question_version_status::QUESTION_STATUS_READY], $extra);
    return question_bank::get_qtype($type)->save_question((object)['qtype' => $type, 'category' => $cat->id, 'contextid' => $cat->contextid], $form);
}
function desktop_choice($cat, $name, $text, array $answers, array $fractions, bool $single) {
    $none = ['text' => '', 'format' => FORMAT_HTML];
    return desktop_question('multichoice', $cat, $name, $text, ['single' => $single ? 1 : 0, 'shuffleanswers' => 0, 'answernumbering' => 'abc',
        'answer' => array_map(fn ($a) => ['text' => $a, 'format' => FORMAT_HTML], $answers), 'fraction' => $fractions,
        'feedback' => array_fill(0, count($answers), $none), 'correctfeedback' => $none, 'partiallycorrectfeedback' => $none,
        'incorrectfeedback' => $none, 'shownumcorrect' => 0]);
}
function desktop_number($cat, $name, $text, $answer) {
    return desktop_question('numerical', $cat, $name, $text, ['answer' => [$answer], 'fraction' => ['1.0'], 'tolerance' => [0],
        'feedback' => [['text' => '', 'format' => FORMAT_HTML]], 'unitrole' => 3, 'unitpenalty' => 0.1, 'unitgradingtypes' => 1,
        'unitsleft' => 0, 'multichoicedisplay' => 0, 'unit' => [''], 'multiplier' => [1.0]]);
}
$img = fn ($file, $alt, $w = 80, $h = 80) => '<img src="@@PLUGINFILE@@/' . $file . '" alt="' . $alt . '" width="' . $w . '" height="' . $h . '">';
$long = implode('', array_map(fn ($i) => "<p>Background paragraph $i. This sentence only makes the question taller than the browser window.</p>", range(1, 22)));

// Images. The provider must see each picture next to its own option or the question text.
$q = [];
$q['cond'] = desktop_choice($cat, 'Picture in condition', '<p>What colour is the circle in the picture?</p>' . $img('cond-green.png', 'diagram'),
    ['Red', 'Green', 'Blue'], ['0.0', '1.0', '0.0'], true);
$q['options'] = desktop_choice($cat, 'Pictures as options', '<p>Which figure shows the green circle?</p>',
    [$img('o1.png', '2sedscee'), $img('o2.png', '3sedscee'), $img('o3.png', '1sedscee'), $img('o4.png', '4sedscee')], ['0.0', '0.0', '1.0', '0.0'], true);
$q['both'] = desktop_choice($cat, 'Pictures in condition and options', '<p>Which option has the same colour as this square?</p>' . $img('both-blue.png', 'Option picture'),
    [$img('b1.png', 'Option picture'), $img('b2.png', 'Option picture'), '<p>Two pictures ' . $img('b3.png', 'Option picture') . ' and ' . $img('b4.png', 'Option picture') . '</p>'],
    ['0.0', '1.0', '0.0'], true);
$q['number'] = desktop_number($cat, 'Picture and number', '<p>Write the result shown in the picture.</p>' . $img('sum.png', 'Math picture', 300, 90), '4');
$q['many'] = desktop_choice($cat, 'Several picture answers', '<p>Select every picture with a green circle.</p>',
    [$img('m1.png', 'image'), $img('m2.png', 'image'), $img('m3.png', 'image'), $img('m4.png', 'image')], ['0.5', '-0.5', '0.5', '-0.5'], false);
$q['long'] = desktop_choice($cat, 'Long question with pictures', '<p>Look at the first picture.</p>' . $img('long-top.png', 'start') . $long .
    '<p>The second picture is at the end of the question text.</p>' . $img('long-end.png', 'end') . '<p>Which colour do both pictures share?</p>',
    ['Red', 'Yellow', 'Blue'], ['0.0', '1.0', '0.0'], true);
$q['noalt'] = desktop_choice($cat, 'Option picture without description', '<p>Which picture is red?</p>',
    [$img('n1.png', ''), $img('n2.png', '')], ['1.0', '0.0'], true);

// Formulas. MathJax renders TeX; Chrome's accessibility tree keeps only a flat list of symbols.
$q['linear'] = desktop_number($cat, 'Linear equation', '<p>Solve 3x + 5 = 20. What is x?</p>', '5');
$q['fraction'] = desktop_number($cat, 'Fraction', '<p>Evaluate \(\frac{x+1}{x-1}\) at \(x = 3\).</p>', '2');
$q['root'] = desktop_number($cat, 'Power index root', '<p>Let \(x_1 = 3\). Compute \(\sqrt{x_1^2 + 16}\).</p>', '5');
$q['nested'] = desktop_choice($cat, 'Nested fraction', '<p>What is the value of \(\dfrac{1}{1+\dfrac{1}{2}}\)?</p>', ['2/3', '3/2', '1/3'], ['1.0', '0.0', '0.0'], true);
$q['matrix'] = desktop_number($cat, 'Matrix', '<p>Compute the determinant of \(\begin{pmatrix}2 & 1\\\\ 3 & 4\end{pmatrix}\).</p>', '5');
$q['sum'] = desktop_number($cat, 'Sum and integral', '<p>Compute \(\displaystyle\sum_{k=1}^{4} k + \int_{0}^{2} x\,dx\).</p>', '12');
$q['formulaimage'] = desktop_number($cat, 'Formula picture', '<p>Solve the equation in the picture.</p>' . $img('formula.png', 'equation', 260, 60), '7');
$q['similar'] = desktop_choice($cat, 'Similar expressions', '<p>Which expression equals 2 when x = 3?</p>',
    ['\(\frac{x+1}{x-1}\)', '\(x+\frac{1}{x}-1\)', '\(\frac{x+1}{x}-1\)', '\((x+1)^2\)'], ['1.0', '0.0', '0.0', '0.0'], true);
$q['mixed'] = desktop_number($cat, 'Text formula and picture', '<p>The picture shows a square with side \(a = 3\) cm. Its area is \(a^2\). Enter the area in square centimetres.</p>' . $img('square.png', 'square'), '9');
$q['mathml'] = desktop_number($cat, 'Native MathML', '<p>Evaluate <math><mfrac><mrow><mn>6</mn><mo>+</mo><mn>2</mn></mrow><mrow><mn>6</mn><mo>−</mo><mn>2</mn></mrow></mfrac></math>.</p>', '2');

$answers = fn ($key) => array_values($DB->get_records('question_answers', ['question' => $q[$key]->id], 'id'));
$shape = function ($w, $h, $draw) { $im = imagecreatetruecolor($w, $h); imagefill($im, 0, 0, imagecolorallocate($im, 255, 255, 255)); $draw($im); ob_start(); imagepng($im); $png = ob_get_clean(); imagedestroy($im); return $png; };
$colours = ['red' => [220, 40, 40], 'green' => [30, 160, 60], 'blue' => [40, 60, 220], 'yellow' => [230, 200, 30]];
$circle = fn ($c) => $shape(80, 80, function ($im) use ($c, $colours) { imagefilledellipse($im, 40, 40, 60, 60, imagecolorallocate($im, ...$colours[$c])); });
$square = fn ($c) => $shape(80, 80, function ($im) use ($c, $colours) { imagefilledrectangle($im, 12, 12, 68, 68, imagecolorallocate($im, ...$colours[$c])); });
$text = fn ($w, $h, $s) => $shape($w, $h, function ($im) use ($s) { imagestring($im, 5, 12, (int)(imagesy($im) / 2 - 8), $s, imagecolorallocate($im, 0, 0, 0)); });
$store = function ($name, $area, $itemid, $png) use ($context) {
    get_file_storage()->create_file_from_string(['contextid' => $context->id, 'component' => 'question', 'filearea' => $area,
        'itemid' => $itemid, 'filepath' => '/', 'filename' => $name], $png);
};
$store('cond-green.png', 'questiontext', $q['cond']->id, $circle('green'));
foreach (['red', 'blue', 'green', 'yellow'] as $i => $c) $store('o' . ($i + 1) . '.png', 'answer', $answers('options')[$i]->id, $circle($c));
$store('both-blue.png', 'questiontext', $q['both']->id, $square('blue'));
$store('b1.png', 'answer', $answers('both')[0]->id, $square('red'));
$store('b2.png', 'answer', $answers('both')[1]->id, $square('blue'));
$store('b3.png', 'answer', $answers('both')[2]->id, $square('green'));
$store('b4.png', 'answer', $answers('both')[2]->id, $square('green'));
$store('sum.png', 'questiontext', $q['number']->id, $text(300, 90, '2 + 2 = ?'));
foreach (['green', 'red', 'green', 'blue'] as $i => $c) $store('m' . ($i + 1) . '.png', 'answer', $answers('many')[$i]->id, $circle($c));
$store('long-top.png', 'questiontext', $q['long']->id, $circle('yellow'));
$store('long-end.png', 'questiontext', $q['long']->id, $square('yellow'));
$store('n1.png', 'answer', $answers('noalt')[0]->id, $circle('red'));
$store('n2.png', 'answer', $answers('noalt')[1]->id, $circle('blue'));
$store('formula.png', 'questiontext', $q['formulaimage']->id, $text(260, 60, 'x^2 = 49,  x > 0'));
$store('square.png', 'questiontext', $q['mixed']->id, $shape(80, 80, function ($im) { imagerectangle($im, 10, 10, 70, 70, imagecolorallocate($im, 0, 0, 0)); imagestring($im, 5, 36, 30, 'a', imagecolorallocate($im, 0, 0, 0)); }));

$quiz = $gen->create_module('quiz', ['course' => $course->id, 'name' => 'FloatAI desktop media quiz', 'questionsperpage' => 1, 'navmethod' => 'free', 'attempts' => 0]);
foreach (array_values($q) as $i => $question) quiz_add_quiz_question($question->id, $quiz, $i + 1);
\mod_quiz\quiz_settings::create($quiz->id)->get_grade_calculator()->recompute_quiz_sumgrades();
// The e2e tests find each question by its 0-based page.
echo json_encode(['cmid' => (int)$quiz->cmid, 'pages' => array_flip(array_keys($q))]), "\n";
