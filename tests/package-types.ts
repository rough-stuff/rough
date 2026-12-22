import rough = require('..');
import roughDefault from '..';

const generated = rough.generator().rectangle(0, 0, 10, 10);
const generatedDefault = roughDefault.generator().rectangle(0, 0, 10, 10);

rough.newSeed();
roughDefault.newSeed();
void generated;
void generatedDefault;
