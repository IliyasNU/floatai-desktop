<?php
// Test-only media quiz in its own course; run inside the isolated Moodle container.
define('CLI_SCRIPT', true);
require(__DIR__ . '/config.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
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
$cat = $gen->get_plugin_generator('core_question')->create_question_category(['contextid' => $context->id]);
function desktop_question($type, $cat, $text, $extra) {
    $form = (object)array_merge(['category' => $cat->id . ',' . $cat->contextid, 'name' => 'Desktop media ' . $type,
        'questiontext' => ['text' => $text, 'format' => FORMAT_HTML], 'generalfeedback' => ['text' => '', 'format' => FORMAT_HTML],
        'defaultmark' => 1, 'penalty' => 0, 'status' => \core_question\local\bank\question_version_status::QUESTION_STATUS_READY], $extra);
    return question_bank::get_qtype($type)->save_question((object)['qtype' => $type, 'category' => $cat->id, 'contextid' => $cat->contextid], $form);
}
$mc = desktop_question('multichoice', $cat, '<p>Which option shows a blue shape?</p>', [
    'single' => 1, 'shuffleanswers' => 0, 'answernumbering' => 'abc',
    'answer' => [['text' => '<img src="@@PLUGINFILE@@/blue.png" alt="Option picture" width="80" height="80">', 'format' => FORMAT_HTML],
        ['text' => '<img src="@@PLUGINFILE@@/red.png" alt="Option picture" width="80" height="80">', 'format' => FORMAT_HTML]],
    'fraction' => ['1.0', '0.0'], 'feedback' => [['text' => '', 'format' => FORMAT_HTML], ['text' => '', 'format' => FORMAT_HTML]],
    'correctfeedback' => ['text' => '', 'format' => FORMAT_HTML], 'partiallycorrectfeedback' => ['text' => '', 'format' => FORMAT_HTML],
    'incorrectfeedback' => ['text' => '', 'format' => FORMAT_HTML], 'shownumcorrect' => 0]);
$short = desktop_question('shortanswer', $cat, '<p>Write the result shown in the picture.</p><img src="@@PLUGINFILE@@/sum.png" alt="Math picture" width="300" height="90">', [
    'usecase' => 0, 'answer' => ['4'], 'fraction' => ['1.0'], 'feedback' => [['text' => '', 'format' => FORMAT_HTML]]]);
$answers = array_values($DB->get_records('question_answers', ['question' => $mc->id], 'id'));
foreach ([['blue.png', $answers[0]->id, 'answer', 0], ['red.png', $answers[1]->id, 'answer', 1], ['sum.png', $short->id, 'questiontext', 2]] as [$name, $id, $area, $which]) {
    $im = imagecreatetruecolor($which === 2 ? 300 : 80, $which === 2 ? 90 : 80);
    imagefill($im, 0, 0, imagecolorallocate($im, 255, 255, 255));
    if ($which === 2) imagestring($im, 5, 50, 35, '2 + 2 = ?', imagecolorallocate($im, 0, 0, 0));
    else imagefilledellipse($im, 40, 40, 60, 60, imagecolorallocate($im, $which ? 220 : 20, 50, $which ? 20 : 220));
    ob_start(); imagepng($im); $png = ob_get_clean(); imagedestroy($im);
    get_file_storage()->create_file_from_string(['contextid' => $context->id, 'component' => 'question', 'filearea' => $area,
        'itemid' => $id, 'filepath' => '/', 'filename' => $name], $png);
}
$quiz = $gen->create_module('quiz', ['course' => $course->id, 'name' => 'FloatAI desktop media quiz', 'questionsperpage' => 1, 'navmethod' => 'free', 'attempts' => 0]);
quiz_add_quiz_question($mc->id, $quiz, 1); quiz_add_quiz_question($short->id, $quiz, 2);
\mod_quiz\quiz_settings::create($quiz->id)->get_grade_calculator()->recompute_quiz_sumgrades();
echo json_encode(['cmid' => (int)$quiz->cmid]), "\n";
