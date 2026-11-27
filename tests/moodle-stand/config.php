<?php
// Moodle configuration for the local FloatAI stand. Test values only.
unset($CFG);
global $CFG;
$CFG = new stdClass();

$CFG->dbtype    = 'pgsql';
$CFG->dblibrary = 'native';
$CFG->dbhost    = 'db';
$CFG->dbname    = 'moodle';
$CFG->dbuser    = 'moodle';
$CFG->dbpass    = 'floatai-stand-db';
$CFG->prefix    = 'm_';
$CFG->dboptions = ['dbport' => 5432];

$CFG->wwwroot   = 'http://localhost:8765';
$CFG->dataroot  = '/var/www/moodledata';
$CFG->admin     = 'admin';
$CFG->directorypermissions = 02777;
$CFG->noemailever = true;

require_once(__DIR__ . '/lib/setup.php');
