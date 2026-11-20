import numpy as np
from scene_geometry import polygon_from_element, polygon_signed_distance, paired_ego_clearance, swept_ego_clearance, target_local_to_world, source_target_headings


def test_concave_polygon_inside_outside_boundary_and_coordinate_transform():
    vertices = np.array([[0., 0.], [3., 0.], [3., 1.], [1., 1.], [1., 3.], [0., 3.]])
    points = np.array([[.5, .5], [2., 2.], [0., 1.], [2., .5]])
    result = polygon_signed_distance(points, vertices)
    np.testing.assert_allclose(result, [.5, -1., 0., .5])
    angle = .731;c, s = np.cos(angle), np.sin(angle)
    rotation = np.array([[c, -s], [s, c]])
    transformed = polygon_signed_distance(points @ rotation.T + [50., -17.], vertices @ rotation.T + [50., -17.])
    np.testing.assert_allclose(result, transformed, atol=1e-12)


def test_source_polygon_parser_keeps_valid_vertices_and_rejects_bow_tie():
    good, error = polygon_from_element({'xyz': [[0, 2, 2, 0, 0], [0, 0, 1, 1, 0], [0] * 5]})
    assert error is None and good['area_m2'] == 2. and good['vertices'].shape == (4, 2)
    bad, error = polygon_from_element({'xyz': [[0, 2, 0, 2], [0, 2, 2, 0]]})
    assert bad is None and error.startswith('invalid_polygon:')
    bad, error = polygon_from_element({'xyz': [[0, 1], [0, 0]]})
    assert bad is None and error == 'fewer_than_three_vertices'


def test_multiple_closing_and_consecutive_duplicate_vertices_preserve_geometry():
    polygon, error = polygon_from_element({'xyz': [[0, 0, 2, 2, 0, 0, 0], [0, 0, 0, 1, 1, 0, 0]]})
    assert error is None and polygon['vertices'].shape == (4, 2)
    np.testing.assert_allclose(polygon_signed_distance([[1., .5], [3., .5]], polygon['vertices']), [.5, -1.])


def test_oriented_ego_clearance_uses_body_and_target_extent():
    points = np.array([[3., 0.], [0., 2.], [0., 0.]])
    ego = np.zeros_like(points);yaw = np.zeros(len(points))
    result = paired_ego_clearance(points, ego, yaw, .5, 4., 2.)
    np.testing.assert_allclose(result, [.5, .5, -1.5])
    rotated = paired_ego_clearance(points @ np.array([[0., 1.], [-1., 0.]]), ego, yaw + np.pi / 2, .5, 4., 2.)
    np.testing.assert_allclose(result, rotated)


def test_route_membership_and_simultaneous_proximity_are_distinct():
    point = np.array([[10., 0.]])
    route = np.array([[0., 0.], [10., 0.]])
    clearance, at = swept_ego_clearance(point, route, np.zeros(2), .5, 4., 2.)
    current = paired_ego_clearance(point, route[:1], np.zeros(1), .5, 4., 2.)
    assert current[0] == 7.5 and clearance[0] == -1.5 and at[0] == 1


def test_missing_geometry_and_nonfinite_points_remain_unknown():
    points = np.array([[0., 0.], [np.nan, 0.]])
    values, indexes = swept_ego_clearance(points, np.empty((0, 2)), np.empty(0), .5, 4., 2.)
    assert np.isnan(values).all() and (indexes == -1).all()
    values, indexes = swept_ego_clearance(points, np.zeros((1, 2)), np.zeros(1), .5, 4., 2.)
    assert np.isnan(values[1]) and indexes[1] == -1


def test_source_heading_and_inverse_reference_frame_keep_stationary_target_orientation():
    pose = np.array([[0., -1., 0., 10.], [1., 0., 0., 20.], [0., 0., 1., 0.], [0., 0., 0., 1.]])
    stamp_ms = 1700000000000
    frames = [{'LIDAR_TOP': {'timestamp': stamp_ms}, 'RTK': {'transform_matrix': pose.tolist()}}]
    labels = {str(stamp_ms): {'tracking_id': [7], 'bboxes': [[2., 0., 0., .5, .5, 1.7, 0.]]}}
    heading = source_target_headings(frames, labels, np.array([stamp_ms * 1000]), np.array([7]), np.array([[10., 22.]]), 1e-8)
    np.testing.assert_allclose(heading, [np.pi / 2])
    # In this reference frame, target forward is +Y even when velocity is zero.
    np.testing.assert_allclose(target_local_to_world([[0., 1.]], [10., 22.], heading[0]), [[10., 23.]])
