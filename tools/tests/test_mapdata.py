"""Tests for tools/mapdata.py: scripts change the data files without undoing hand edits.

    python3 -m unittest discover tools/tests        (needs ruamel.yaml)
"""
import os
import sys
import tempfile
import textwrap
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import mapdata  # noqa: E402

BUILDING = textwrap.dedent('''\
    # the building
    name: Test Hall
    floors:
      - { id: "0", label: LL }
      - { id: "4", label: "4" }
    departments:
      EECS:
        name: Department of Electrical Engineering and Computer Sciences
        url: https://eecs.berkeley.edu
      STAT:   # statistics
        name: Department of Statistics

    # the frame
    frame: { width: 100, height: 50, origin: [5, 7] }
    streets: []
''')

FLOOR_4 = textwrap.dedent('''\
    # Floor 4: a comment at the top.

    4111:
      name: Office
      type: office
      department: EECS
      occupants:
        - Ada Lovelace   # chair
        - Alan Turing
      tags: [faculty]

    # vacant since the fall
    4113:
      name: Office
      type: office

    4130:   # the big kitchen
      name: Social Kitchen / Working Lounge
      type: amenity
      caption: true

    # ---- Rooms without a room number ----

    ne-stair:
      name: Northeast Stair
      type: circulation
      icon: stairs
      label: Stair
      wing: Northeast
      tags: [stairs]

    room-1: { type: service }

    room-2:
      type: service
''')


class DataDir(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = os.path.join(self.tmp.name, 'data')
        self.notes = os.path.join(self.tmp.name, 'notes')
        os.makedirs(os.path.join(self.data, 'rooms'))
        os.makedirs(os.path.join(self.data, 'shapes'))
        self.write('building.yaml', BUILDING)
        self.write('rooms/floor-4.yaml', FLOOR_4)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, text):
        with open(os.path.join(self.data, name), 'w', encoding='utf-8') as f:
            f.write(text)

    def read(self, name='rooms/floor-4.yaml'):
        with open(os.path.join(self.data, name), encoding='utf-8') as f:
            return f.read()

    def rooms(self):
        return mapdata.RoomsFile(mapdata.rooms_path('4', self.data))


class RoomsFileTest(DataDir):
    def test_nothing_to_do_leaves_the_file_alone(self):
        rooms = self.rooms()
        rooms.set('4111', 'department', 'EECS')
        self.assertFalse(rooms.save())
        self.assertEqual(self.read(), FLOOR_4)

    def test_a_name_added_to_a_list_touches_one_line(self):
        rooms = self.rooms()
        rooms.set('4111', 'occupants', ['Ada Lovelace', 'Alan Turing', 'Grace Hopper'])
        self.assertTrue(rooms.save())
        self.assertEqual(self.read(), FLOOR_4.replace('    - Alan Turing\n', '    - Alan Turing\n    - Grace Hopper\n'))

    def test_a_name_removed_keeps_the_comment_beside_the_other(self):
        rooms = self.rooms()
        rooms.set('4111', 'occupants', ['Ada Lovelace'])
        rooms.save()
        self.assertEqual(self.read(), FLOOR_4.replace('    - Alan Turing\n', ''))

    def test_the_last_name_removed_takes_the_field_with_it(self):
        rooms = self.rooms()
        rooms.set('4111', 'occupants', [])
        rooms.save()
        self.assertEqual(self.read(), FLOOR_4.replace('  occupants:\n    - Ada Lovelace   # chair\n    - Alan Turing\n', ''))

    def test_a_first_occupant_goes_in_the_usual_place(self):
        rooms = self.rooms()
        rooms.set('4113', 'occupants', ['Floriberto "Javier" Garcia'])
        rooms.set('4113', 'department', 'STAT')
        rooms.save()
        self.assertIn('4113:\n  name: Office\n  type: office\n  department: STAT\n  occupants:\n    - Floriberto "Javier" Garcia\n\n4130:', self.read())
        self.assertIn('# vacant since the fall\n4113:', self.read())

    def test_fields_change_in_place_and_keep_the_key_comment(self):
        rooms = self.rooms()
        rooms.set('4130', 'name', 'Kitchen')
        rooms.set('4130', 'caption', None)
        rooms.set('4111', 'tags', ['faculty', 'reservable'])
        rooms.set('ne-stair', 'tags', [])
        rooms.save()
        text = self.read()
        self.assertIn('4130:   # the big kitchen\n  name: Kitchen\n  type: amenity\n\n', text)
        self.assertIn('  tags: [faculty, reservable]\n', text)
        self.assertIn('  wing: Northeast\n\nroom-1', text)

    def test_a_room_written_on_one_line_is_rewritten(self):
        rooms = self.rooms()
        rooms.set('room-1', 'name', 'Mail Room')
        rooms.save()
        self.assertIn('room-1:\n  name: Mail Room\n  type: service\n\nroom-2:', self.read())

    def test_new_rooms_go_in_number_order_and_others_at_the_end(self):
        rooms = self.rooms()
        rooms.add('4112', {'name': 'Office', 'type': 'office'})
        rooms.add('4100', {'name': 'Lobby', 'type': 'circulation'})
        rooms.add('4199', {'name': 'Lab', 'type': 'lab', 'tags': ['wet', 'a, b']})
        rooms.add('west-stair', {'name': 'West Stair', 'type': 'circulation', 'label': ''})
        rooms.add('room-3', {'type': 'service'})
        rooms.save()
        text = self.read()
        self.assertEqual(list(mapdata.read_room_info('4', self.data)),
                         ['4100', '4111', '4112', '4113', '4130', '4199', 'ne-stair', 'west-stair', 'room-1', 'room-2', 'room-3'])
        self.assertIn('# Floor 4: a comment at the top.\n\n4100:\n  name: Lobby\n  type: circulation\n\n4111:', text)
        self.assertIn('  tags: [faculty]\n\n4112:\n  name: Office\n  type: office\n\n# vacant since the fall\n4113:', text)
        self.assertIn('  caption: true\n\n4199:\n  name: Lab\n  type: lab\n  tags: [wet, "a, b"]\n\n# ---- Rooms without a room number ----', text)
        # a named room without a number goes ahead of the rooms nobody has named
        self.assertIn('  tags: [stairs]\n\nwest-stair:\n  name: West Stair\n  type: circulation\n  label: ""\n\nroom-1: { type: service }\n', text)
        self.assertTrue(text.endswith('room-2:\n  type: service\n\nroom-3:\n  type: service\n'))

    def test_a_removed_room_takes_its_comment_and_one_blank_line(self):
        rooms = self.rooms()
        rooms.remove('4113')
        rooms.remove('room-2')
        rooms.save()
        text = self.read()
        self.assertIn('  tags: [faculty]\n\n4130:   # the big kitchen', text)
        self.assertNotIn('vacant', text)
        self.assertTrue(text.endswith('room-1: { type: service }\n'))

    def test_a_new_floor_starts_with_its_header(self):
        rooms = mapdata.open_rooms('0', self.data)
        rooms.add('B1010', {'name': 'Open Study', 'type': 'study'})
        rooms.add('main-stair', {'name': 'Main Stair', 'type': 'circulation'})
        rooms.save()
        text = self.read('rooms/floor-ll.yaml')
        self.assertTrue(text.startswith('# Lower Level: what each room is'))
        self.assertTrue(text.endswith('`npm run data:check`.\n\nB1010:\n  name: Open Study\n  type: study\n\nmain-stair:\n  name: Main Stair\n  type: circulation\n'))

    def test_awkward_text_survives(self):
        names = ['Björn Hartmann', "Men's: room", '- dash', '1984', 'yes', 'Tab\there', '🚨 Fare Gates (Turnstiles)', 'a #b', 'trailing:', "O'Neil, Jr."]
        rooms = self.rooms()
        rooms.set('4113', 'occupants', names)
        rooms.set('4113', 'label', 'Gender\nNeutral')
        rooms.set('4113', 'tags', names)
        rooms.save()
        got = mapdata.read_room_info('4', self.data)['4113']
        self.assertEqual(got['occupants'], names)
        self.assertEqual(got['tags'], names)
        self.assertEqual(got['label'], 'Gender\nNeutral')
        self.assertIn('  label: "Gender\\nNeutral"\n', self.read())
        self.assertIn('    - Björn Hartmann\n', self.read())


class NamesTest(unittest.TestCase):
    def test_same_person(self):
        same = [('Krste Asanović', 'krste asanovic'), ('Bo Chan', 'Bo Chen'), ('Venkat Guruswami', 'Venkatesan Guruswami'),
                ('Aditya Parameswararan', 'Aditya Parameswaran'), ('Henry Corrigan-Gibbs', 'Henry Corrigan Gibbs'), ('John Kubiatowicz', 'John D. Kubiatowicz')]
        for a, b in same:
            self.assertTrue(mapdata.same_person(a, b), (a, b))
        for a, b in [('Ann Lee', 'Ed Moy'), ('Tangherlini', 'Fernando Perez'), ('Ada Fraser', 'Amanda Dillon')]:
            self.assertFalse(mapdata.same_person(a, b), (a, b))


class SyncTest(DataDir):
    def occupants(self, room):
        return mapdata.read_room_info('4', self.data)[room].get('occupants', [])

    def sync(self, source, said, **kw):
        return mapdata.sync_occupants(source, said, data=self.data, notes=self.notes, **kw)

    def test_only_what_changed_in_the_source_is_passed_on(self):
        # the first import: nothing is known about the source, so its names are all new
        self.sync('directory', {'4111': ['Ada Lovelace', 'Alan Turing'], '4113': ['Grace Hopper']})
        self.assertEqual(self.occupants('4111'), ['Ada Lovelace', 'Alan Turing'])
        self.assertEqual(self.occupants('4113'), ['Grace Hopper'])
        once = self.read()

        # by hand: Grace moved out, Edsger moved in next door, Alan's name is corrected
        rooms = self.rooms()
        rooms.set('4113', 'occupants', [])
        rooms.set('4111', 'occupants', ['Ada Lovelace', 'Alan M. Turing', 'Edsger Dijkstra'])
        rooms.save()
        by_hand = self.read()

        # the source says the same again: nothing is undone
        report = self.sync('directory', {'4111': ['Ada Lovelace', 'Alan Turing'], '4113': ['Grace Hopper']})
        self.assertEqual(self.read(), by_hand)
        self.assertNotEqual(by_hand, once)
        self.assertIn('4113: Grace Hopper (removed by hand)', '\n'.join(report))

        # the source changes: Ada leaves, Barbara arrives; the hand edits still stand
        self.sync('directory', {'4111': ['Alan Turing', 'Barbara Liskov'], '4113': ['Grace Hopper']})
        self.assertEqual(self.occupants('4111'), ['Alan M. Turing', 'Edsger Dijkstra', 'Barbara Liskov'])
        self.assertEqual(self.occupants('4113'), [])
        self.assertEqual(mapdata.read_notes('directory', self.notes)['occupants'], {'4111': ['Alan Turing', 'Barbara Liskov'], '4113': ['Grace Hopper']})

    def test_a_second_source_adds_nobody_twice_and_the_first_wins_spellings(self):
        self.sync('sheets', {'4111': ['Ada Lovelace', 'Alan Turing', 'Venkat Guruswami'], '9999': ['No Body']})
        self.assertEqual(self.occupants('4111'), ['Ada Lovelace', 'Alan Turing', 'Venkat Guruswami'])
        self.sync('directory', {'4111': ['Venkatesan Guruswami', 'Alan Turing']}, prefer_spelling=True)
        self.assertEqual(self.occupants('4111'), ['Ada Lovelace', 'Alan Turing', 'Venkatesan Guruswami'])
        # ... but not over a spelling someone typed
        rooms = self.rooms()
        rooms.set('4113', 'occupants', ['Bo Chen'])
        rooms.save()
        self.sync('directory', {'4111': ['Venkatesan Guruswami', 'Alan Turing'], '4113': ['Bo Chan']}, prefer_spelling=True)
        self.assertEqual(self.occupants('4113'), ['Bo Chen'])

    def test_a_source_respelling_a_name_and_a_dry_run(self):
        self.sync('directory', {'4113': ['Jon Smith']})
        before = self.read()
        report = self.sync('directory', {'4113': ['John Smith']}, dry_run=True)
        self.assertEqual(self.read(), before)
        self.assertIn('dry run', report[0])
        self.assertEqual(mapdata.read_notes('directory', self.notes)['occupants'], {'4113': ['Jon Smith']})
        self.sync('directory', {'4113': ['John Smith']})
        self.assertEqual(self.occupants('4113'), ['John Smith'])

    def test_rooms_not_on_the_map_are_reported(self):
        report = self.sync('directory', {'9999': ['No Body']})
        self.assertIn('9999', report[-1])

    def test_values_follow_the_source_until_someone_changes_them(self):
        dept = lambda room: mapdata.read_room_info('4', self.data)[room].get('department')
        sync = lambda said: mapdata.sync_values('sheets', 'department', said, data=self.data, notes=self.notes)
        # 4111 already says EECS by hand and the source agrees; 4113 is new
        sync({'4': {'4111': 'EECS', '4113': 'EECS'}})
        self.assertEqual((dept('4111'), dept('4113')), ('EECS', 'EECS'))
        rooms = self.rooms()
        rooms.set('4111', 'department', 'STAT')
        rooms.save()
        report = sync({'4': {'4111': 'EECS', '4113': 'STAT', '4130': 'STAT'}})
        self.assertEqual((dept('4111'), dept('4113'), dept('4130')), ('STAT', 'STAT', 'STAT'))
        self.assertIn('left as edited by hand', '\n'.join(report))
        sync({'4': {'4111': 'EECS'}})
        self.assertEqual((dept('4111'), dept('4113'), dept('4130')), ('STAT', None, None))

    def test_tags_follow_the_source(self):
        tags = lambda room: mapdata.read_room_info('4', self.data)[room].get('tags', [])
        sync = lambda said: mapdata.sync_tag('sheets', 'reservable', said, data=self.data, notes=self.notes)
        sync({'4': ['4111', '4113']})
        self.assertEqual((tags('4111'), tags('4113')), (['faculty', 'reservable'], ['reservable']))
        rooms = self.rooms()
        rooms.set('4111', 'tags', ['faculty'])
        rooms.save()
        sync({'4': ['4111', '4113']})
        self.assertEqual(tags('4111'), ['faculty'])
        sync({'4': []})
        self.assertEqual((tags('4111'), tags('4113')), (['faculty'], []))

    def test_new_departments_join_the_list(self):
        self.assertEqual(mapdata.add_departments(['EECS', 'D-Lab', "Dean's Office", 'Energy: Climate'], self.data), ['D-Lab', "Dean's Office", 'Energy: Climate'])
        text = self.read('building.yaml')
        # at the end of the block, with nothing under them yet; what was there is untouched
        self.assertIn("  STAT:   # statistics\n    name: Department of Statistics\n  D-Lab:\n  Dean's Office:\n  \"Energy: Climate\":\n\n# the frame\nframe:", text)
        self.assertIn('    url: https://eecs.berkeley.edu\n', text)
        self.assertEqual(mapdata.add_departments(['D-Lab'], self.data), [])


SQUARE = [[0, 0], [10, 0], [10, 10], [0, 10]]


def traced(**rooms):
    return {'outline': [[0, 0], [100, 0], [100, 50], [0, 50]], 'islands': [], 'doors': [], 'pois': [], 'desks': [],
            'rooms': {k: {'polygon': v} for k, v in rooms.items()}}


class ShapesTest(DataDir):
    def write_shapes(self, shapes, **kw):
        return mapdata.write_shapes('4', shapes, data=self.data, notes=self.notes, **kw)

    def shapes(self):
        return {k: v['polygon'] for k, v in mapdata.read_shapes('4', self.data)['rooms'].items()}

    def test_a_shape_edited_by_hand_is_kept(self):
        moved = [[p[0] + 20, p[1]] for p in SQUARE]
        self.write_shapes(traced(**{'4111': SQUARE, '4113': moved, 'room-1': SQUARE}))
        self.assertEqual(self.read('shapes/floor-4.yaml').count('\n  4111: [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]\n'), 1)
        first = self.read('shapes/floor-4.yaml')
        self.assertEqual(self.write_shapes(traced(**{'4111': SQUARE, '4113': moved, 'room-1': SQUARE})), {'kept': [], 'dropped': []})
        self.assertEqual(self.read('shapes/floor-4.yaml'), first)

        # by hand: 4111 is redrawn and a booth is drawn in
        hand = [[1, 1], [9, 1], [9, 9], [1, 9]]
        booth = [[50, 5], [55, 5], [55, 9]]
        text = first.replace('  4111: [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]', '  4111: [[1, 1], [9, 1], [9, 9], [1, 9]]')
        self.write('shapes/floor-4.yaml', text.replace('  room-1:', '  booth: [[50, 5], [55, 5], [55, 9]]\n  room-1:'))

        # the next trace moves every room, drops room-1 and finds 4130
        wider = [[0, 0], [12, 0], [12, 10], [0, 10]]
        report = self.write_shapes(traced(**{'4130': SQUARE, '4111': wider, '4113': wider}))
        self.assertEqual(report, {'kept': ['4111', 'booth'], 'dropped': ['room-1']})
        self.assertEqual(self.shapes(), {'4111': hand, '4113': wider, '4130': SQUARE, 'booth': booth})

        # ... unless the trace is asked to win, or the hand shape's line is deleted
        self.write_shapes(traced(**{'4111': wider}), overwrite_edited=True)
        self.assertEqual(self.shapes(), {'4111': wider})

    def test_arcs_holes_and_arrows_round_trip(self):
        shapes = traced(**{'4111': [[0, 0, 0.25], [10, 0], [10, 10, 0.00001]]})
        shapes['rooms']['atrium-stair'] = {'polygon': SQUARE, 'holes': [SQUARE], 'arrow': [[1, 1], [2, 2]]}
        shapes['doors'] = [{'a': [1, 2], 'b': [3, 4], 'open': [5, 6], 'leaves': 2, 'shown': True, 'name': 'Suite, south entrance'}]
        shapes['pois'] = [{'id': 'entrance-1', 'name': 'Entrance 1', 'kind': 'exit', 'at': [1.26, 2]}]
        self.write_shapes(shapes)
        got = mapdata.read_shapes('4', self.data)
        self.assertEqual(got['rooms']['4111']['polygon'], [[0.0, 0.0, 0.25], [10.0, 0.0], [10.0, 10.0]])
        self.assertEqual(got['rooms']['atrium-stair'], {'polygon': [[float(x), float(y)] for x, y in SQUARE], 'holes': [[[float(x), float(y)] for x, y in SQUARE]], 'arrow': [[1.0, 1.0], [2.0, 2.0]]})
        self.assertEqual(got['doors'], [{'a': [1.0, 2.0], 'b': [3.0, 4.0], 'open': [5.0, 6.0], 'leaves': 2, 'shown': True, 'name': 'Suite, south entrance'}])
        self.assertEqual(got['pois'], [{'id': 'entrance-1', 'name': 'Entrance 1', 'kind': 'exit', 'at': [1.3, 2.0]}])
        # what was read back is what the tracer wrote: nothing counts as edited
        self.assertEqual(self.write_shapes(shapes), {'kept': [], 'dropped': []})

    def test_traced_rooms_get_entries_and_vanished_ones_are_tidied(self):
        self.write_shapes(traced(**{'4111': SQUARE, '4130': SQUARE, '4200': SQUARE, 'room-1': SQUARE, 'room-9': SQUARE}))
        report = mapdata.add_traced_rooms('4', {
            '4111': {'name': 'Faculty Office', 'type': 'office'},  # exists: its entry is not the tracer's to change
            '4200': {'name': 'Lab', 'type': 'lab', 'caption': True},
            'room-9': {'type': 'service'},
        }, data=self.data)
        self.assertEqual(report, {'added': ['4200', 'room-9'], 'removed': ['room-2'], 'orphans': ['4113', 'ne-stair']})
        info = mapdata.read_room_info('4', self.data)
        self.assertEqual(info['4111']['name'], 'Office')
        self.assertEqual(info['4200'], {'name': 'Lab', 'type': 'lab', 'caption': True})
        self.assertNotIn('room-2', info)
        self.assertEqual([r['name'] for r in mapdata.read_rooms('4', self.data)], ['Office 4111', 'Social Kitchen / Working Lounge 4130', 'Lab 4200', 'Room', 'Room'])


if __name__ == '__main__':
    unittest.main()
