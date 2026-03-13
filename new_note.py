import os
import sys
import time
import argparse

parser = argparse.ArgumentParser()
parser.add_argument('-o', action='store_true', help='open the file with notepad', dest='open')

args = parser.parse_args()
print('args', args)

should_open = args.open

filename = f'notepad-bak-{time.time_ns()}.txt'
abs_filepath = os.path.abspath(filename)
print(filename)
open(filename, 'a+').close()

# os.system(f'notepad.exe {abs_filepath }')
#notepad_filepath_list = ['c:/Windows/System32/notepad.exe', 'c:/Windows/notepad.exe']
# for notepad_filepath in notepad_filepath_list:
#    notepad_filepath = os.path.abspath(notepad_filepath)
#    if os.path.exists(notepad_filepath):
#        # os.spawnl(os.P_NOWAIT, notepad_filepath, [abs_filepath,])
#        os.spawnlp(os.P_NOWAIT, notepad_filepath, notepad_filepath, abs_filepath)
#        os._exit(0)

if should_open:
    if os.name == 'nt':
        os.system(f'notepad.exe {abs_filepath }')
